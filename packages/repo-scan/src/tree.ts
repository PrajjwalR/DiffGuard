import { CONTEXT_LIMITS, estimateTokens } from '@ai-code-reviewer/shared';
import type { ExclusionReason } from './rules.js';
import type { ScannedFile, ScanResult } from './scan.js';

/**
 * Why a file in the tree can or cannot be selected:
 * - `selectable`: may be selected (it may still carry possible-secret warnings).
 * - `blocked`: a high-confidence credential was found; never selectable.
 * - `too-long`: over the per-file context limit; cannot be sent whole.
 * - `excluded`: excluded by default rules or `.gitignore`; never read.
 */
export type TreeFileStatus = 'selectable' | 'blocked' | 'too-long' | 'excluded';

export interface TreeFile {
  kind: 'file';
  path: string;
  name: string;
  status: TreeFileStatus;
  /** Present for scanned files (everything except `excluded`). */
  scanned?: ScannedFile;
  /** Present for `excluded` files. */
  exclusion?: ExclusionReason;
}

export interface TreeFolder {
  kind: 'folder';
  /** '' for the selected folder itself. */
  path: string;
  name: string;
  children: TreeNode[];
  /** Set when the folder itself was excluded and never opened (it has no children). */
  exclusion?: ExclusionReason;
  /** Selectable files anywhere below this folder. */
  selectableCount: number;
}

export type TreeNode = TreeFile | TreeFolder;

export interface FileTree {
  root: TreeFolder;
  /** Every node by path ('' is the root). */
  byPath: ReadonlyMap<string, TreeNode>;
  /** Selectable file paths below each folder, in tree order. */
  selectableUnder: ReadonlyMap<string, readonly string[]>;
}

const byName = (a: TreeNode, b: TreeNode) =>
  a.kind !== b.kind
    ? a.kind === 'folder'
      ? -1
      : 1
    : a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });

function fileStatus(file: ScannedFile): TreeFileStatus {
  if (file.secrets.some((finding) => finding.confidence === 'high')) return 'blocked';
  if (file.overContextLimit) return 'too-long';
  return 'selectable';
}

/** Builds the folder tree of a scan: readable files plus excluded files and folders. */
export function buildFileTree(result: ScanResult): FileTree {
  const root: TreeFolder = {
    kind: 'folder',
    path: '',
    name: result.rootName,
    children: [],
    selectableCount: 0,
  };
  const byPath = new Map<string, TreeNode>([['', root]]);

  const folderFor = (path: string): TreeFolder => {
    const existing = byPath.get(path);
    if (existing?.kind === 'folder') return existing;
    const slash = path.lastIndexOf('/');
    const parent = folderFor(slash === -1 ? '' : path.slice(0, slash));
    const folder: TreeFolder = {
      kind: 'folder',
      path,
      name: path.slice(slash + 1),
      children: [],
      selectableCount: 0,
    };
    parent.children.push(folder);
    byPath.set(path, folder);
    return folder;
  };
  const parentOf = (path: string) => {
    const slash = path.lastIndexOf('/');
    return folderFor(slash === -1 ? '' : path.slice(0, slash));
  };
  const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

  for (const file of result.files) {
    const node: TreeFile = {
      kind: 'file',
      path: file.path,
      name: nameOf(file.path),
      status: fileStatus(file),
      scanned: file,
    };
    parentOf(file.path).children.push(node);
    byPath.set(file.path, node);
  }
  for (const entry of result.excluded) {
    if (entry.kind === 'directory') {
      folderFor(entry.path).exclusion = entry.reason;
    } else {
      const node: TreeFile = {
        kind: 'file',
        path: entry.path,
        name: nameOf(entry.path),
        status: 'excluded',
        exclusion: entry.reason,
      };
      parentOf(entry.path).children.push(node);
      byPath.set(entry.path, node);
    }
  }

  const selectableUnder = new Map<string, string[]>();
  const finish = (folder: TreeFolder): string[] => {
    folder.children.sort(byName);
    const paths: string[] = [];
    for (const child of folder.children) {
      if (child.kind === 'folder') paths.push(...finish(child));
      else if (child.status === 'selectable') paths.push(child.path);
    }
    folder.selectableCount = paths.length;
    selectableUnder.set(folder.path, paths);
    return paths;
  };
  finish(root);
  return { root, byPath, selectableUnder };
}

export type CheckState = 'checked' | 'unchecked' | 'mixed';

/** Selected-file counts per folder, so every visible row's state is O(1). */
export function selectedCounts(selected: ReadonlySet<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const path of selected) {
    let slash = path.lastIndexOf('/');
    while (slash !== -1) {
      const folder = path.slice(0, slash);
      counts.set(folder, (counts.get(folder) ?? 0) + 1);
      slash = folder.lastIndexOf('/');
    }
    counts.set('', (counts.get('') ?? 0) + 1);
  }
  return counts;
}

/**
 * A folder's checkbox. `lockedCounts` (from `selectedCounts` of the locked
 * files) leaves out selectable files that cannot be chosen right now, such as
 * files already in the review.
 */
export function folderCheckState(
  folder: TreeFolder,
  counts: ReadonlyMap<string, number>,
  lockedCounts?: ReadonlyMap<string, number>,
): CheckState {
  const count = counts.get(folder.path) ?? 0;
  const available = folder.selectableCount - (lockedCounts?.get(folder.path) ?? 0);
  if (count === 0 || available <= 0) return 'unchecked';
  return count >= available ? 'checked' : 'mixed';
}

/** Selectable files that are locked (e.g. already in the review), for `folderCheckState`. */
export function lockedSelectable(tree: FileTree, locked: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const path of locked) {
    const node = tree.byPath.get(path);
    if (node?.kind === 'file' && node.status === 'selectable') out.add(path);
  }
  return out;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * Toggles a file, or every selectable file in a folder: a fully selected folder
 * is cleared, otherwise all of its selectable files are selected. Files that
 * are not selectable, or are `locked`, are never added. Returns a new set.
 */
export function toggleSelection(
  tree: FileTree,
  selected: ReadonlySet<string>,
  path: string,
  locked: ReadonlySet<string> = NONE,
): Set<string> {
  const node = tree.byPath.get(path);
  const next = new Set(selected);
  if (!node) return next;
  if (node.kind === 'file') {
    if (node.status !== 'selectable' || locked.has(path)) return next;
    if (next.has(path)) next.delete(path);
    else next.add(path);
    return next;
  }
  const paths = (tree.selectableUnder.get(path) ?? []).filter((p) => !locked.has(p));
  const allSelected = paths.length > 0 && paths.every((p) => next.has(p));
  for (const p of paths) {
    if (allSelected) next.delete(p);
    else next.add(p);
  }
  return next;
}

/** One rendered row of the tree. */
export interface TreeRow {
  node: TreeNode;
  /** 1 for children of the selected folder. */
  level: number;
  /** 1-based position among visible siblings, and their count (for aria-posinset/setsize). */
  posInSet: number;
  setSize: number;
  parentPath: string | null;
  /** Folder rows only: whether its children are shown. */
  expanded: boolean;
}

export interface RowOptions {
  /** Folders the user expanded. Ignored while searching (matches are always shown). */
  expanded: ReadonlySet<string>;
  /** Case-insensitive substring of the path; '' shows everything. */
  query: string;
  showExcluded: boolean;
}

const isExcluded = (node: TreeNode) =>
  node.kind === 'file' ? node.status === 'excluded' : node.exclusion !== undefined;

/**
 * The rows currently visible, in order. While searching, every folder on the
 * way to a match is shown expanded, and folders without matches are hidden.
 */
export function visibleRows(
  tree: FileTree,
  { expanded, query, showExcluded }: RowOptions,
): TreeRow[] {
  const needle = query.trim().toLowerCase();
  const matchCache = new Map<TreeNode, boolean>();
  const matches = (node: TreeNode): boolean => {
    const cached = matchCache.get(node);
    if (cached !== undefined) return cached;
    let result: boolean;
    if (!showExcluded && isExcluded(node)) result = false;
    else if (needle === '') result = true;
    else if (node.path.toLowerCase().includes(needle)) result = true;
    else result = node.kind === 'folder' && node.children.some(matches);
    matchCache.set(node, result);
    return result;
  };

  const rows: TreeRow[] = [];
  const walk = (folder: TreeFolder, level: number) => {
    const children = folder.children.filter(matches);
    children.forEach((node, index) => {
      const open =
        node.kind === 'folder' &&
        node.exclusion === undefined &&
        (needle !== '' || expanded.has(node.path));
      rows.push({
        node,
        level,
        posInSet: index + 1,
        setSize: children.length,
        parentPath: folder.path === '' ? null : folder.path,
        expanded: open,
      });
      if (open && node.kind === 'folder') walk(node, level + 1);
    });
  };
  walk(tree.root, 1);
  return rows;
}

export interface SelectionTotals {
  files: number;
  chars: number;
  tokens: number;
  /** Selected files with possible-secret findings (they will need confirmation). */
  possibleSecrets: number;
  overFileLimit: boolean;
  overCharLimit: boolean;
}

/** What the selection would add to a review, against the existing context limits. */
export function selectionTotals(tree: FileTree, selected: ReadonlySet<string>): SelectionTotals {
  let chars = 0;
  let possibleSecrets = 0;
  let files = 0;
  for (const path of selected) {
    const node = tree.byPath.get(path);
    if (node?.kind !== 'file' || !node.scanned) continue;
    files++;
    chars += node.scanned.chars;
    if (node.scanned.secrets.length > 0) possibleSecrets++;
  }
  return {
    files,
    chars,
    tokens: estimateTokens(chars),
    possibleSecrets,
    overFileLimit: files > CONTEXT_LIMITS.maxFiles,
    overCharLimit: chars > CONTEXT_LIMITS.maxTotalChars,
  };
}
