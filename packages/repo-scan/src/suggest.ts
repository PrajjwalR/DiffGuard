import { CONTEXT_LIMITS, detectLanguage } from '@ai-code-reviewer/shared';
import { importLanguage, parseImports } from './imports.js';
import type { ComputedImport, ImportLanguage } from './imports.js';
import { basename, RepoIndex, resolveImport } from './resolve.js';
import type { ResolvedImport } from './resolve.js';
import type { ExclusionReason } from './rules.js';
import type { ScannedFile, ScanResult } from './scan.js';

/** Import relationships of a scan, in both directions. Built in the browser from metadata only. */
export interface DependencyGraph {
  index: RepoIndex;
  files: ReadonlyMap<string, ScannedFile>;
  /** For each file, the files that import it, with the import that does. */
  importers: ReadonlyMap<string, readonly { path: string; ref: ResolvedImport }[]>;
  excluded: ReadonlyMap<string, ExclusionReason>;
}

const followed = (ref: ResolvedImport) =>
  (ref.status === 'resolved' || ref.status === 'uncertain') && ref.target !== undefined;

export function buildDependencyGraph(result: ScanResult): DependencyGraph {
  const index = new RepoIndex(result);
  const files = new Map(result.files.map((file) => [file.path, file]));
  const importers = new Map<string, { path: string; ref: ResolvedImport }[]>();
  for (const file of result.files) {
    for (const ref of file.imports) {
      if (!followed(ref) || ref.target === file.path) continue;
      const target = ref.target ?? '';
      const list = importers.get(target);
      if (list?.some((entry) => entry.path === file.path)) continue;
      if (list) list.push({ path: file.path, ref });
      else importers.set(target, [{ path: file.path, ref }]);
    }
  }
  const excluded = new Map(result.excluded.map((entry) => [entry.path, entry.reason]));
  return { index, files, importers, excluded };
}

// ---- Roles (the same rules as the server's context builder) ----

export type FileRole = 'test' | 'types' | 'source' | 'other';

const NON_CODE_LANGUAGES = new Set([
  'markdown',
  'json',
  'yaml',
  'toml',
  'xml',
  'html',
  'css',
  'scss',
]);

export function isTestPath(path: string): boolean {
  const lower = path.toLowerCase();
  const name = basename(lower);
  return (
    /(^|\/)(__tests__|tests?|spec)\//.test(lower) ||
    /\.(test|spec)\.[^.]+$/.test(name) ||
    /^test_.*\.py$/.test(name) ||
    /_test\.(py|go)$/.test(name) ||
    name === 'conftest.py'
  );
}

export function fileRole(path: string): FileRole {
  if (isTestPath(path)) return 'test';
  const name = basename(path.toLowerCase());
  if (
    name.endsWith('.d.ts') ||
    name.endsWith('.pyi') ||
    /^(types?|interfaces?)\.[a-z]+$/.test(name)
  ) {
    return 'types';
  }
  const language = detectLanguage(path);
  return language === null || NON_CODE_LANGUAGES.has(language) ? 'other' : 'source';
}

/** File name without folders, test markers, or extensions: `price` for `src/price.test.ts`. */
export const stemOf = (path: string) =>
  (
    basename(path)
      .replace(/^test_/, '')
      .split('.')[0]
      ?.replace(/_test$/, '') ?? ''
  ).toLowerCase();

// ---- Finding the changed file in the folder ----

export type ChangedFileMatch =
  | { kind: 'exact'; path: string }
  /** The folder path ends with the changed file's name, and only one does. */
  | { kind: 'suffix'; path: string }
  /** Several folder files could be the changed file; the user chooses. */
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'none' };

const MAX_CANDIDATES = 20;

/** Locates the changed file (Step 1's file name) among the scanned files. */
export function findChangedFile(graph: DependencyGraph, fileName: string): ChangedFileMatch {
  const name = fileName
    .trim()
    .replaceAll('\\', '/')
    .replace(/^(\.\/)+/, '')
    .replace(/^\/+/, '');
  if (name === '') return { kind: 'none' };
  const lower = name.toLowerCase();
  const sameName = graph.index.withBaseName(basename(lower));
  const exact = sameName.find((path) => path.toLowerCase() === lower);
  if (exact) return { kind: 'exact', path: exact };
  // Either path may be longer: `cart.ts` for `src/cart.ts`, or `shop/src/cart.ts` (with the folder's name).
  const bySuffix = sameName.filter((path) => {
    const candidate = path.toLowerCase();
    return candidate.endsWith(`/${lower}`) || lower.endsWith(`/${candidate}`);
  });
  if (bySuffix.length === 1 && bySuffix[0]) return { kind: 'suffix', path: bySuffix[0] };
  const candidates = (bySuffix.length > 1 ? bySuffix : sameName).slice(0, MAX_CANDIDATES);
  return candidates.length > 0 ? { kind: 'ambiguous', candidates } : { kind: 'none' };
}

// ---- Suggestions ----

export type SuggestionReasonKind =
  | 'imported-by-change'
  | 'types-imported-by-change'
  | 'removed-import'
  | 'imports-change'
  | 'test-imports-change'
  | 'test-name-match'
  | 'step-two-dependency'
  | 'step-two-importer'
  | 'step-two-test';

export interface SuggestionReason {
  kind: SuggestionReasonKind;
  /** Plain-language explanation shown to the user. */
  text: string;
  /** The relationship is a guess (path alias, module root, name match); `note` says why. */
  uncertain: boolean;
  note?: string;
  /** The step-one file this step-two relationship goes through. */
  via?: string;
}

/** Why a suggestion can or cannot be selected (the same rules as the file tree). */
export type SuggestionStatus = 'selectable' | 'blocked' | 'too-long';

export interface Suggestion {
  path: string;
  /** 1: directly related to the changed file; 2: through one other file. */
  step: 1 | 2;
  score: number;
  reasons: SuggestionReason[];
  /** Every reason is a guess. */
  uncertain: boolean;
  role: FileRole;
  status: SuggestionStatus;
  chars: number;
  /** Possible-secret findings: selectable, but need confirmation before sending. */
  possibleSecrets: number;
}

/** The changed file's own imports that cannot be suggested, so the user knows what is missing. */
export interface ChangedFileImports {
  /** Relative imports with no matching file. */
  missing: ResolvedImport[];
  /** Targets that exist but were excluded (never read). */
  excluded: ResolvedImport[];
  /** Package names (outside the folder). */
  packages: string[];
  /** Imports whose path is computed at run time. */
  computed: ComputedImport[];
}

export interface SuggestionResult {
  changedPath: string;
  /** null: imports are not detected for this language; only name-matched tests are suggested. */
  language: ImportLanguage | null;
  suggestions: Suggestion[];
  changedImports: ChangedFileImports;
  /** Step-two exploration stopped early on a very connected file. */
  limited: boolean;
}

export interface ChangedCode {
  /** The changed file's path in the folder. */
  path: string;
  /** Version A and B from Step 1. Version B's imports are used when present, so new imports count. */
  original?: string;
  modified?: string;
}

const SCORE: Readonly<Record<SuggestionReasonKind, number>> = {
  'imported-by-change': 100,
  'types-imported-by-change': 85,
  'test-imports-change': 95,
  'imports-change': 90,
  'removed-import': 70,
  'test-name-match': 60,
  'step-two-test': 50,
  'step-two-importer': 45,
  'step-two-dependency': 40,
};
/** Uncertain relationships rank below certain ones of the same kind. */
const UNCERTAIN_FACTOR = 0.6;
/** Step-one files explored for step two, and step-two files kept. */
const MAX_STEP_TWO_SOURCES = 50;
const MAX_STEP_TWO_RESULTS = 100;

const lineText = (line: number | undefined) => (line ? ` (line ${line})` : '');

function statusOf(file: ScannedFile): SuggestionStatus {
  if (file.secrets.some((finding) => finding.confidence === 'high')) return 'blocked';
  return file.overContextLimit ? 'too-long' : 'selectable';
}

function scoreOf(reasons: readonly SuggestionReason[]): number {
  const scores = reasons
    .map((reason) => SCORE[reason.kind] * (reason.uncertain ? UNCERTAIN_FACTOR : 1))
    .sort((a, b) => b - a);
  const extra = Math.min(15, 5 * (scores.length - 1));
  return Math.round((scores[0] ?? 0) + extra);
}

/**
 * Files related to the changed file, ranked, each with the reasons it was
 * suggested. Explores up to two import steps: what the changed code imports
 * and what imports it (and their tests), then one file further. Uses only
 * scan metadata and the Step 1 code; nothing is read from the folder or sent.
 */
export function suggestRelatedFiles(
  graph: DependencyGraph,
  changed: ChangedCode,
): SuggestionResult {
  const changedPath = changed.path;
  const language = importLanguage(detectLanguage(changedPath));
  const found = new Map<string, { step: 1 | 2; reasons: SuggestionReason[] }>();
  const add = (path: string, step: 1 | 2, reason: SuggestionReason) => {
    if (path === changedPath || !graph.files.has(path)) return;
    const entry = found.get(path);
    if (!entry) {
      found.set(path, { step, reasons: [reason] });
      return;
    }
    if (step > entry.step) return;
    if (!entry.reasons.some((r) => r.kind === reason.kind && r.via === reason.via)) {
      entry.reasons.push(reason);
    }
  };
  const uncertainOf = (ref: ResolvedImport) =>
    ref.status === 'uncertain'
      ? { uncertain: true, ...(ref.note ? { note: ref.note } : {}) }
      : { uncertain: false };

  // Step one, dependencies: Version B's imports (or the folder copy's), plus imports Version A had.
  const changedImports: ChangedFileImports = {
    missing: [],
    excluded: [],
    packages: [],
    computed: [],
  };
  const dependencies = new Set<string>();
  if (language) {
    const resolveText = (text: string) => {
      const parsed = parseImports(language, text);
      return {
        refs: parsed.imports.flatMap((ref) =>
          resolveImport(graph.index, changedPath, language, ref),
        ),
        computed: parsed.computed,
      };
    };
    const modified = changed.modified?.trim() ? resolveText(changed.modified) : null;
    const current = modified ?? {
      refs: graph.files.get(changedPath)?.imports ?? [],
      computed: graph.files.get(changedPath)?.computedImports ?? [],
    };
    const previous = changed.original?.trim() ? resolveText(changed.original).refs : [];

    const currentTargets = new Set<string>();
    for (const ref of current.refs) {
      if (followed(ref) && ref.target) {
        currentTargets.add(ref.target);
        dependencies.add(ref.target);
        add(ref.target, 1, {
          kind: ref.kind === 'type' ? 'types-imported-by-change' : 'imported-by-change',
          text:
            ref.kind === 'type'
              ? `Its types are imported by the changed file${lineText(ref.line)}`
              : `Imported by the changed file${lineText(ref.line)}`,
          ...uncertainOf(ref),
        });
      } else if (ref.status === 'missing') changedImports.missing.push(ref);
      else if (ref.status === 'excluded') changedImports.excluded.push(ref);
      else if (ref.status === 'external') {
        const name = packageName(ref.specifier, language);
        if (!changedImports.packages.includes(name)) changedImports.packages.push(name);
      }
    }
    changedImports.computed = current.computed;
    for (const ref of previous) {
      if (!followed(ref) || !ref.target || currentTargets.has(ref.target)) continue;
      dependencies.add(ref.target);
      add(ref.target, 1, {
        kind: 'removed-import',
        text: `Imported by Version A but not Version B${lineText(ref.line)}: the change removed this import`,
        ...uncertainOf(ref),
      });
    }
  }

  // Step one, importers and tests.
  const directImporters = graph.importers.get(changedPath) ?? [];
  const importerPaths = new Set<string>();
  for (const { path, ref } of directImporters) {
    importerPaths.add(path);
    const test = isTestPath(path);
    add(path, 1, {
      kind: test ? 'test-imports-change' : 'imports-change',
      text: test
        ? `Test that imports the changed file${lineText(ref.line)}`
        : `Imports the changed file${lineText(ref.line)}`,
      ...uncertainOf(ref),
    });
  }
  const stem = stemOf(changedPath);
  if (stem && !isTestPath(changedPath)) {
    for (const file of graph.files.values()) {
      if (importerPaths.has(file.path) || !isTestPath(file.path)) continue;
      if (stemOf(file.path) !== stem || file.path === changedPath) continue;
      add(file.path, 1, {
        kind: 'test-name-match',
        text: 'Test with a matching name',
        uncertain: true,
        note: 'Matched by file name only; no import of the changed file was found',
      });
    }
  }

  // Step two: one file further, from the strongest step-one files.
  const stepOne = [...found.entries()]
    .map(([path, entry]) => ({ path, score: scoreOf(entry.reasons), entry }))
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  let limited = stepOne.length > MAX_STEP_TWO_SOURCES;
  let stepTwoCount = 0;
  const addStepTwo = (path: string, reason: SuggestionReason) => {
    if (found.has(path) || path === changedPath || !graph.files.has(path)) {
      if (found.get(path)?.step === 2) add(path, 2, reason);
      return;
    }
    if (stepTwoCount >= MAX_STEP_TWO_RESULTS) {
      limited = true;
      return;
    }
    stepTwoCount++;
    add(path, 2, reason);
  };
  for (const { path: via, entry } of stepOne.slice(0, MAX_STEP_TWO_SOURCES)) {
    const viaUncertain = entry.reasons.every((reason) => reason.uncertain);
    const viaName = `\`${basename(via)}\``;
    if (dependencies.has(via)) {
      for (const ref of graph.files.get(via)?.imports ?? []) {
        if (!followed(ref) || !ref.target) continue;
        const uncertain = viaUncertain || ref.status === 'uncertain';
        addStepTwo(ref.target, {
          kind: 'step-two-dependency',
          text: `Imported by ${viaName}, which the changed file imports`,
          uncertain,
          ...(uncertain ? { note: ref.note ?? 'Reached through an uncertain relationship' } : {}),
          via,
        });
      }
    }
    if (importerPaths.has(via) && !isTestPath(via)) {
      for (const { path, ref } of graph.importers.get(via) ?? []) {
        const uncertain = viaUncertain || ref.status === 'uncertain';
        const test = isTestPath(path);
        addStepTwo(path, {
          kind: test ? 'step-two-test' : 'step-two-importer',
          text: test
            ? `Test of ${viaName}, which imports the changed file`
            : `Imports ${viaName}, which imports the changed file`,
          uncertain,
          ...(uncertain ? { note: ref.note ?? 'Reached through an uncertain relationship' } : {}),
          via,
        });
      }
    }
  }

  const suggestions: Suggestion[] = [];
  for (const [path, { step, reasons }] of found) {
    const file = graph.files.get(path);
    if (!file) continue;
    suggestions.push({
      path,
      step,
      score: scoreOf(reasons),
      reasons,
      uncertain: reasons.every((reason) => reason.uncertain),
      role: fileRole(path),
      status: statusOf(file),
      chars: file.chars,
      possibleSecrets: file.secrets.filter((finding) => finding.confidence === 'possible').length,
    });
  }
  suggestions.sort((a, b) => a.step - b.step || b.score - a.score || a.path.localeCompare(b.path));
  return { changedPath, language, suggestions, changedImports, limited };
}

/** `react` for `react/jsx-runtime`, `@scope/pkg` for `@scope/pkg/sub`, `os` for `os.path`. */
function packageName(specifier: string, language: ImportLanguage): string {
  if (language === 'python') return specifier.split('.')[0] ?? specifier;
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

export interface Budget {
  /** Related files already in the review, and their characters. */
  usedFiles: number;
  usedChars: number;
}

/**
 * The suggestions selected automatically: certain, selectable suggestions
 * without possible secrets, in rank order, while they fit the review limits
 * together with the files already in the review. The user can change it.
 */
export function defaultSelection(
  suggestions: readonly Suggestion[],
  { usedFiles, usedChars }: Budget,
  isUnavailable: (path: string) => boolean = () => false,
): string[] {
  const picked: string[] = [];
  let files = usedFiles;
  let chars = usedChars;
  for (const suggestion of suggestions) {
    if (files >= CONTEXT_LIMITS.maxFiles) break;
    if (
      suggestion.uncertain ||
      suggestion.status !== 'selectable' ||
      suggestion.possibleSecrets > 0 ||
      isUnavailable(suggestion.path) ||
      chars + suggestion.chars > CONTEXT_LIMITS.maxTotalChars
    ) {
      continue;
    }
    picked.push(suggestion.path);
    files++;
    chars += suggestion.chars;
  }
  return picked;
}
