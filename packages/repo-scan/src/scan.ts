import {
  CONTEXT_LIMITS,
  countLines,
  detectLanguage,
  detectSecrets,
  looksBinary,
} from '@ai-code-reviewer/shared';
import type { SecretFinding } from '@ai-code-reviewer/shared';
import { GitignoreRules } from './gitignore.js';
import { importLanguage, parseImports } from './imports.js';
import type { ComputedImport, ImportRef } from './imports.js';
import { RepoIndex, resolveImport } from './resolve.js';
import type { ResolvedImport } from './resolve.js';
import { directoryExclusion, fileExclusion } from './rules.js';
import type { ExclusionReason } from './rules.js';
import type { ScanEntry, ScanFile, ScanRoot } from './sources.js';

/**
 * Limits that keep a scan bounded on very large folders. The review itself
 * still uses `CONTEXT_LIMITS` (20 files, 150,000 characters); these only bound
 * discovery.
 */
export const SCAN_LIMITS = {
  /** Files and folders looked at, including excluded ones. */
  maxEntries: 50_000,
  /** Candidate source files read for checks. */
  maxReadFiles: 20_000,
  /** Total bytes read across all candidate files. */
  maxReadBytes: 30 * 1024 * 1024,
  /** Files above this are listed as too large and never read. */
  maxFileBytes: 512 * 1024,
  /** Folder nesting depth, which also stops symlink loops. */
  maxDepth: 64,
  /** `.gitignore` files above this are ignored (and reported). */
  maxGitignoreBytes: 256 * 1024,
} as const;

export type ScanLimits = { [K in keyof typeof SCAN_LIMITS]: number };

/** A readable text file that passed every default rule. Contents are not kept. */
export interface ScannedFile {
  path: string;
  language: string | null;
  bytes: number;
  chars: number;
  lines: number;
  /** Over the per-file context limit: listed, but it cannot be sent whole. */
  overContextLimit: boolean;
  /** Secret findings (never the matched text). A `high` finding blocks the file. */
  secrets: SecretFinding[];
  /** Imports (JavaScript, TypeScript, Python), resolved against the folder. Empty for other languages. */
  imports: ResolvedImport[];
  /** Imports whose path is computed at run time and cannot be followed. */
  computedImports: ComputedImport[];
}

export interface ExcludedEntry {
  path: string;
  kind: 'file' | 'directory';
  reason: ExclusionReason;
}

export interface ScanResult {
  rootName: string;
  files: ScannedFile[];
  excluded: ExcludedEntry[];
  /** `.gitignore` files that were applied. */
  gitignoreFiles: number;
  /** A scan limit was reached; some files were not looked at or read. */
  truncated: boolean;
  stats: { entries: number; bytesRead: number; durationMs: number };
}

export interface ScanProgress {
  entries: number;
  files: number;
  excluded: number;
}

export interface ScanOptions {
  signal?: AbortSignal;
  onProgress?: (progress: ScanProgress) => void;
  limits?: Partial<ScanLimits>;
}

/** Result of re-reading one scanned file when the user approves it. */
export type ReadOutcome =
  | { ok: true; path: string; content: string; secrets: SecretFinding[] }
  | { ok: false; path: string; reason: 'not-found' | 'changed' | ExclusionReason };

export interface ScanSession {
  result: ScanResult;
  /**
   * Reads a scanned file again, at approval time. Fails with `changed` when its
   * size or modification time differ from the scan, so stale previews are never sent.
   */
  readFile(path: string): Promise<ReadOutcome>;
}

const PROGRESS_EVERY = 250;
const BINARY_SNIFF_BYTES = 8000;

type Decoded = { ok: true; text: string } | { ok: false; reason: ExclusionReason };

function decode(buffer: ArrayBuffer): Decoded {
  const bytes = new Uint8Array(buffer);
  if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0))
    return { ok: false, reason: 'binary-content' };
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, reason: 'not-utf8' };
  }
  return looksBinary(text) ? { ok: false, reason: 'binary-content' } : { ok: true, text };
}

/**
 * Walks the folder the user selected and returns what could be analyzed, what
 * was excluded, and why. Excluded folders are never opened; excluded files are
 * never read. Contents of candidate files are read once for checks and then
 * dropped; only metadata is kept.
 */
export async function scanFolder(root: ScanRoot, options: ScanOptions = {}): Promise<ScanSession> {
  const limits: ScanLimits = { ...SCAN_LIMITS, ...options.limits };
  const { signal, onProgress } = options;
  const started = Date.now();
  const gitignore = new GitignoreRules();
  const files: ScannedFile[] = [];
  const excluded: ExcludedEntry[] = [];
  const handles = new Map<
    string,
    { open: () => Promise<ScanFile>; size: number; lastModified: number | undefined }
  >();
  let entries = 0;
  let bytesRead = 0;
  let readFiles = 0;
  let truncated = false;
  /** Parsed while the text is in memory; resolved once every path is known. */
  const pendingImports = new Map<string, ImportRef[]>();

  const report = () => onProgress?.({ entries, files: files.length, excluded: excluded.length });
  const exclude = (path: string, kind: ExcludedEntry['kind'], reason: ExclusionReason) => {
    excluded.push({ path, kind, reason });
  };

  const readGitignore = async (base: string, entry: Extract<ScanEntry, { kind: 'file' }>) => {
    const file = await entry.file();
    const path = base ? `${base}/.gitignore` : '.gitignore';
    if (file.size > limits.maxGitignoreBytes) return exclude(path, 'file', 'too-large');
    const decoded = decode(await file.arrayBuffer());
    if (decoded.ok) gitignore.add(base, decoded.text);
  };

  const visitFile = async (path: string, entry: Extract<ScanEntry, { kind: 'file' }>) => {
    // Sensitive files are always labelled as such; otherwise .gitignore is the clearer reason.
    const defaultReason = fileExclusion(path);
    const ruleReason =
      defaultReason === 'sensitive'
        ? defaultReason
        : gitignore.isIgnored(path, false)
          ? 'gitignored'
          : defaultReason;
    if (ruleReason) return exclude(path, 'file', ruleReason);
    const file = await entry.file();
    if (file.size > limits.maxFileBytes) return exclude(path, 'file', 'too-large');
    if (readFiles >= limits.maxReadFiles || bytesRead + file.size > limits.maxReadBytes) {
      truncated = true;
      return exclude(path, 'file', 'limit');
    }
    readFiles++;
    bytesRead += file.size;
    const decoded = decode(await file.arrayBuffer());
    if (!decoded.ok) return exclude(path, 'file', decoded.reason);
    const { text } = decoded;
    if (text.trim() === '') return exclude(path, 'file', 'empty');
    handles.set(path, {
      open: () => entry.file(),
      size: file.size,
      lastModified: file.lastModified,
    });
    const language = detectLanguage(path);
    const parsed = parseImports(language, text);
    if (parsed.imports.length > 0) pendingImports.set(path, parsed.imports);
    files.push({
      path,
      language,
      bytes: file.size,
      chars: text.length,
      lines: countLines(text),
      overContextLimit: text.length > CONTEXT_LIMITS.maxCharsPerFile,
      secrets: detectSecrets(text),
      imports: [],
      computedImports: parsed.computed,
    });
  };

  const visitDirectory = async (base: string, list: AsyncIterable<ScanEntry>, depth: number) => {
    // List the folder first so its .gitignore applies to everything in it.
    const children: ScanEntry[] = [];
    for await (const child of list) {
      signal?.throwIfAborted();
      if (entries >= limits.maxEntries) {
        truncated = true;
        break;
      }
      entries++;
      children.push(child);
      if (entries % PROGRESS_EVERY === 0) report();
    }
    const ignoreFile = children.find(
      (child) => child.kind === 'file' && child.name === '.gitignore',
    );
    if (ignoreFile?.kind === 'file') await readGitignore(base, ignoreFile);

    for (const child of children) {
      signal?.throwIfAborted();
      if (child === ignoreFile) continue;
      const path = base ? `${base}/${child.name}` : child.name;
      if (child.kind === 'file') {
        await visitFile(path, child);
        continue;
      }
      const reason =
        directoryExclusion(child.name) ?? (gitignore.isIgnored(path, true) ? 'gitignored' : null);
      if (reason) exclude(path, 'directory', reason);
      else if (depth + 1 > limits.maxDepth) {
        truncated = true;
        exclude(path, 'directory', 'limit');
      } else await visitDirectory(path, child.entries(), depth + 1);
    }
  };

  await visitDirectory('', root.entries(), 0);
  report();

  const index = new RepoIndex({ files, excluded });
  for (const file of files) {
    const refs = pendingImports.get(file.path);
    const language = importLanguage(file.language);
    if (!refs || !language) continue;
    file.imports = refs.flatMap((ref) => resolveImport(index, file.path, language, ref));
  }

  const byPath = (a: { path: string }, b: { path: string }) => a.path.localeCompare(b.path);
  const result: ScanResult = {
    rootName: root.name,
    files: files.sort(byPath),
    excluded: excluded.sort(byPath),
    gitignoreFiles: gitignore.count,
    truncated,
    stats: { entries, bytesRead, durationMs: Date.now() - started },
  };

  const readFile = async (path: string): Promise<ReadOutcome> => {
    const handle = handles.get(path);
    if (!handle) return { ok: false, path, reason: 'not-found' };
    let file: ScanFile;
    try {
      file = await handle.open();
    } catch {
      return { ok: false, path, reason: 'not-found' };
    }
    if (file.size !== handle.size || file.lastModified !== handle.lastModified) {
      return { ok: false, path, reason: 'changed' };
    }
    const decoded = decode(await file.arrayBuffer());
    if (!decoded.ok) return { ok: false, path, reason: decoded.reason };
    return { ok: true, path, content: decoded.text, secrets: detectSecrets(decoded.text) };
  };

  return { result, readFile };
}
