import type { ImportKind, ImportLanguage, ImportRef } from './imports.js';
import type { ExclusionReason } from './rules.js';

/**
 * What an import points to inside the selected folder:
 * - `resolved`: a file in the folder, found by the language's own rules.
 * - `uncertain`: a best guess (a path alias, a module root, a sibling module);
 *   always shown with its `note`.
 * - `external`: a package or standard-library module, outside the folder.
 * - `missing`: a relative import that no file in the folder satisfies.
 * - `excluded`: the target exists but was excluded (and never read).
 */
export type ImportStatus = 'resolved' | 'uncertain' | 'external' | 'missing' | 'excluded';

export interface ResolvedImport {
  specifier: string;
  line: number;
  kind: ImportKind;
  status: ImportStatus;
  /** Folder path for `resolved`, `uncertain`, and `excluded` (a file, or the excluded folder). */
  target?: string;
  exclusion?: ExclusionReason;
  /** Why a result is uncertain, missing, or external, in plain language. */
  note?: string;
}

export interface IndexedPaths {
  files: readonly { path: string }[];
  excluded: readonly { path: string; kind: 'file' | 'directory'; reason: ExclusionReason }[];
}

const JS_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.jsx', '.mjs', '.cjs'];
const PY_EXTENSIONS = ['.py', '.pyi'];
/** Folders commonly used as the source root (`src/…`), tried for aliases and module roots. */
const SOURCE_ROOTS = ['', 'src'];

export function dirname(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

export function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** Joins and normalizes `..`/`.` segments. Returns null if it climbs above the folder. */
export function joinPath(base: string, relative: string): string | null {
  const segments = base === '' ? [] : base.split('/');
  for (const segment of relative.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (segments.length === 0) return null;
      segments.pop();
    } else segments.push(segment);
  }
  return segments.join('/');
}

const under = (root: string, path: string) => (root === '' ? path : `${root}/${path}`);

function jsCandidates(base: string): string[] {
  const withoutJsExtension = base.replace(/\.(m|c)?jsx?$/, '');
  const stems = withoutJsExtension === base ? [base] : [base, withoutJsExtension];
  return stems.flatMap((stem) =>
    stem === ''
      ? JS_EXTENSIONS.map((extension) => `index${extension}`)
      : [
          stem,
          ...JS_EXTENSIONS.map((extension) => `${stem}${extension}`),
          ...JS_EXTENSIONS.map((extension) => `${stem}/index${extension}`),
        ],
  );
}

function pyCandidates(modulePath: string): string[] {
  if (modulePath === '') return PY_EXTENSIONS.map((extension) => `__init__${extension}`);
  return [
    ...PY_EXTENSIONS.map((extension) => `${modulePath}${extension}`),
    ...PY_EXTENSIONS.map((extension) => `${modulePath}/__init__${extension}`),
  ];
}

type Hit =
  | { status: 'resolved'; target: string }
  | { status: 'excluded'; target: string; exclusion: ExclusionReason };

/**
 * Every path of a scan, for resolving imports. Matching ignores case, as the
 * server's context builder does (macOS and Windows folders are case-insensitive).
 */
export class RepoIndex {
  private readonly files = new Map<string, string>();
  private readonly excludedFiles = new Map<string, { path: string; reason: ExclusionReason }>();
  private readonly excludedDirectories = new Map<
    string,
    { path: string; reason: ExclusionReason }
  >();
  private readonly byBaseName = new Map<string, string[]>();

  constructor({ files, excluded }: IndexedPaths) {
    for (const { path } of files) {
      const lower = path.toLowerCase();
      this.files.set(lower, path);
      const base = basename(lower);
      const list = this.byBaseName.get(base);
      if (list) list.push(path);
      else this.byBaseName.set(base, [path]);
    }
    for (const entry of excluded) {
      const target = entry.kind === 'file' ? this.excludedFiles : this.excludedDirectories;
      target.set(entry.path.toLowerCase(), { path: entry.path, reason: entry.reason });
    }
  }

  has(path: string): boolean {
    return this.files.has(path.toLowerCase());
  }

  /** The first candidate that is a scanned file; otherwise the first that was excluded. */
  find(candidates: readonly string[]): Hit | null {
    for (const candidate of candidates) {
      const found = this.files.get(candidate.toLowerCase());
      if (found) return { status: 'resolved', target: found };
    }
    for (const candidate of candidates) {
      const lower = candidate.toLowerCase();
      const file = this.excludedFiles.get(lower);
      if (file) return { status: 'excluded', target: file.path, exclusion: file.reason };
      // Inside a folder that was excluded (and never opened)?
      let slash = lower.lastIndexOf('/');
      while (slash > 0) {
        const directory = this.excludedDirectories.get(lower.slice(0, slash));
        if (directory) {
          return { status: 'excluded', target: directory.path, exclusion: directory.reason };
        }
        slash = lower.lastIndexOf('/', slash - 1);
      }
    }
    return null;
  }

  /** The only scanned file whose path ends with `/candidate` for any candidate; ambiguity finds nothing. */
  suffix(candidates: readonly string[]): string | null {
    const matches = new Set<string>();
    for (const candidate of candidates) {
      const lower = candidate.toLowerCase();
      for (const path of this.byBaseName.get(basename(lower)) ?? []) {
        const pathLower = path.toLowerCase();
        if (pathLower === lower || pathLower.endsWith(`/${lower}`)) matches.add(path);
      }
    }
    return matches.size === 1 ? ([...matches][0] ?? null) : null;
  }

  /** Scanned files with this file name (case-insensitive). */
  withBaseName(name: string): readonly string[] {
    return this.byBaseName.get(name.toLowerCase()) ?? [];
  }
}

const NOTE = {
  alias: 'Path alias resolved by guessing its root; tsconfig and bundler settings are not read',
  baseUrl: 'Resolved as a path from the project root (baseUrl); a guess',
  sibling: 'Found next to the importing file; whether Python finds it depends on how it is run',
  moduleSuffix: 'Matched by its module path; the package root is a guess',
  outside: 'Points outside the selected folder',
  notFound: 'No file in the selected folder matches',
  package: 'A package, outside the selected folder',
  pythonExternal: 'Not in the selected folder: a standard-library or installed package',
  rootRelative: 'Root-relative import resolved from the folder root; a guess',
  subpath: 'Package subpath import (#…); package.json "imports" are not read',
} as const;

function fromHit(ref: ImportRef, hit: Hit, uncertainNote?: string): ResolvedImport {
  const base = { specifier: ref.specifier, line: ref.line, kind: ref.kind };
  if (hit.status === 'excluded') {
    return { ...base, status: 'excluded', target: hit.target, exclusion: hit.exclusion };
  }
  return uncertainNote
    ? { ...base, status: 'uncertain', target: hit.target, note: uncertainNote }
    : { ...base, status: 'resolved', target: hit.target };
}

function resolveJs(index: RepoIndex, importer: string, ref: ImportRef): ResolvedImport {
  const { specifier } = ref;
  const base = { specifier, line: ref.line, kind: ref.kind };
  if (specifier.startsWith('./') || specifier.startsWith('../') || specifier === '.') {
    const joined = joinPath(dirname(importer), specifier);
    if (joined === null) return { ...base, status: 'missing', note: NOTE.outside };
    const hit = index.find(jsCandidates(joined));
    return hit ? fromHit(ref, hit) : { ...base, status: 'missing', note: NOTE.notFound };
  }
  if (specifier.startsWith('#')) return { ...base, status: 'external', note: NOTE.subpath };

  const alias = /^[@~]\//.test(specifier) ? specifier.slice(2) : null;
  const rootRelative = specifier.startsWith('/') ? specifier.slice(1) : null;
  const tail = alias ?? rootRelative;
  if (tail !== null) {
    for (const root of SOURCE_ROOTS) {
      const hit = index.find(jsCandidates(under(root, tail)));
      if (hit) return fromHit(ref, hit, alias !== null ? NOTE.alias : NOTE.rootRelative);
    }
    const match = index.suffix(jsCandidates(tail));
    if (match) return { ...base, status: 'uncertain', target: match, note: NOTE.alias };
    return { ...base, status: 'missing', note: NOTE.notFound };
  }

  // A bare specifier is a package, unless it names a project path (TypeScript `baseUrl`).
  if (/^[\w-]+\/./.test(specifier) && !specifier.startsWith('node:')) {
    for (const root of SOURCE_ROOTS) {
      const hit = index.find(jsCandidates(under(root, specifier)));
      if (hit?.status === 'resolved') return fromHit(ref, hit, NOTE.baseUrl);
    }
  }
  return { ...base, status: 'external', note: NOTE.package };
}

function resolvePython(index: RepoIndex, importer: string, ref: ImportRef): ResolvedImport[] {
  const { specifier } = ref;
  const base = { specifier, line: ref.line, kind: ref.kind };
  const dots = /^\.*/.exec(specifier)?.[0].length ?? 0;
  const modulePath = specifier.slice(dots).replaceAll('.', '/');
  const names = ref.names ?? [];

  /** `from pkg import a, b`: each name may be a submodule; otherwise the module itself. */
  const resolveAt = (target: string, note?: string): ResolvedImport[] | null => {
    const hits: ResolvedImport[] = [];
    const seen = new Set<string>();
    for (const name of names) {
      const hit = index.find(pyCandidates(under(target, name)));
      if (hit?.status === 'resolved' && !seen.has(hit.target)) {
        seen.add(hit.target);
        const submodule = specifier.endsWith('.') ? `${specifier}${name}` : `${specifier}.${name}`;
        hits.push(fromHit({ ...ref, specifier: submodule }, hit, note));
      }
    }
    if (hits.length === names.length && hits.length > 0) return hits;
    const own = target === '' ? null : index.find(pyCandidates(target));
    if (own && !(own.status === 'resolved' && seen.has(own.target)))
      hits.push(fromHit(ref, own, note));
    return hits.length > 0 ? hits : null;
  };

  if (dots > 0) {
    let directory: string | null = dirname(importer);
    for (let i = 1; i < dots && directory !== null; i++) directory = joinPath(directory, '..');
    if (directory === null) return [{ ...base, status: 'missing', note: NOTE.outside }];
    const target = modulePath === '' ? directory : joinPath(directory, modulePath);
    const found = target === null ? null : resolveAt(target);
    return found ?? [{ ...base, status: 'missing', note: NOTE.notFound }];
  }

  for (const root of SOURCE_ROOTS) {
    const found = resolveAt(under(root, modulePath));
    if (found) return found;
  }
  const sibling = resolveAt(under(dirname(importer), modulePath), NOTE.sibling);
  if (sibling && dirname(importer) !== '' && dirname(importer) !== 'src') return sibling;
  // Single names (`import utils`) are too often standard-library or package names to guess.
  const suffix = modulePath.includes('/') ? index.suffix(pyCandidates(modulePath)) : null;
  if (suffix) return [{ ...base, status: 'uncertain', target: suffix, note: NOTE.moduleSuffix }];
  return [{ ...base, status: 'external', note: NOTE.pythonExternal }];
}

/** Resolves one import of `importer` (a folder path) against the scanned folder. */
export function resolveImport(
  index: RepoIndex,
  importer: string,
  language: ImportLanguage,
  ref: ImportRef,
): ResolvedImport[] {
  return language === 'python'
    ? resolvePython(index, importer, ref)
    : [resolveJs(index, importer, ref)];
}
