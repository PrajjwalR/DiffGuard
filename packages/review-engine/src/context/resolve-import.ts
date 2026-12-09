import { analysisLanguage } from './analyze-file.js';
/**
 * Resolves import specifiers to supplied file paths. Only the paths the user
 * supplied are considered: nothing is looked up on disk or in a registry, so
 * "unresolved" means "not supplied", never "does not exist".
 */

export type ImportResolution =
  /** Matches a supplied path. `viaSuffix` means it matched by trailing path only. */
  | { kind: 'supplied'; path: string; viaSuffix: boolean }
  /** A relative import (or relative-looking alias) that no supplied file satisfies. */
  | { kind: 'missing' }
  /** A package or standard-library module: outside what any review could include. */
  | { kind: 'external' };

const JS_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.jsx', '.mjs', '.cjs'];
const PY_EXTENSIONS = ['.py', '.pyi'];

function dirname(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

/** Joins and normalizes `..`/`.` segments. Returns null if it climbs above the root. */
function joinPath(base: string, relative: string): string | null {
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

/** Strips leading `./` and `../` so a specifier can be matched by its tail. */
const tailOf = (specifier: string) => specifier.replace(/^(\.{1,2}\/)+/, '');

class PathSet {
  private readonly byLower = new Map<string, string>();

  constructor(paths: readonly string[]) {
    for (const path of paths) this.byLower.set(path.toLowerCase(), path);
  }

  exact(candidates: readonly string[]): string | null {
    for (const candidate of candidates) {
      const found = this.byLower.get(candidate.toLowerCase());
      if (found) return found;
    }
    return null;
  }

  /**
   * The supplied path ending with `/candidate` (or equal to it) for any of the
   * candidates, if exactly one path matches. Ambiguity resolves nothing.
   */
  suffix(candidates: readonly string[]): string | null {
    const matches = new Set<string>();
    for (const candidate of candidates) {
      const lower = candidate.toLowerCase();
      for (const [path, original] of this.byLower) {
        if (path === lower || path.endsWith(`/${lower}`)) matches.add(original);
      }
    }
    return matches.size === 1 ? ([...matches][0] ?? null) : null;
  }
}

function jsCandidates(base: string): string[] {
  const withoutJsExtension = base.replace(/\.(m|c)?jsx?$/, '');
  const stems = withoutJsExtension === base ? [base] : [base, withoutJsExtension];
  return stems.flatMap((stem) => [
    stem,
    ...JS_EXTENSIONS.map((extension) => `${stem}${extension}`),
    ...JS_EXTENSIONS.map((extension) => `${stem}/index${extension}`),
  ]);
}

function pyCandidates(modulePath: string): string[] {
  return [
    ...PY_EXTENSIONS.map((extension) => `${modulePath}${extension}`),
    ...PY_EXTENSIONS.map((extension) => `${modulePath}/__init__${extension}`),
  ];
}

export interface Resolver {
  resolve(importer: string | null, language: string | null, specifier: string): ImportResolution;
}

export function createResolver(suppliedPaths: readonly string[]): Resolver {
  const paths = new PathSet(suppliedPaths);

  const found = (path: string | null, viaSuffix: boolean): ImportResolution | null =>
    path ? { kind: 'supplied', path, viaSuffix } : null;

  function resolveJs(importer: string | null, specifier: string): ImportResolution {
    const isRelative = specifier.startsWith('./') || specifier.startsWith('../');
    // Common path aliases (`@/x`, `~/x`) and root-relative imports are matched by suffix.
    const aliasTail = /^[@~]\//.test(specifier) ? specifier.slice(2) : null;

    if (isRelative && importer !== null) {
      const joined = joinPath(dirname(importer), specifier);
      const exact = joined === null ? null : paths.exact(jsCandidates(joined));
      if (exact) return { kind: 'supplied', path: exact, viaSuffix: false };
    }
    if (isRelative || aliasTail !== null) {
      const tail = aliasTail ?? tailOf(specifier);
      return found(paths.suffix(jsCandidates(tail)), true) ?? { kind: 'missing' };
    }
    return { kind: 'external' };
  }

  function resolvePy(importer: string | null, specifier: string): ImportResolution {
    const dots = /^\.*/.exec(specifier)?.[0].length ?? 0;
    const modulePath = specifier.slice(dots).replaceAll('.', '/');

    if (dots > 0) {
      if (importer !== null) {
        let base: string | null = dirname(importer);
        for (let i = 1; i < dots && base !== null; i++) base = joinPath(base, '..');
        if (base !== null) {
          const target = modulePath === '' ? base : joinPath(base, modulePath);
          const exact = target === null ? null : paths.exact(pyCandidates(target));
          if (exact) return { kind: 'supplied', path: exact, viaSuffix: false };
        }
      }
      if (modulePath === '') return { kind: 'missing' };
      return found(paths.suffix(pyCandidates(modulePath)), true) ?? { kind: 'missing' };
    }
    // Absolute imports: a supplied module if one matches, otherwise a package or stdlib.
    return found(paths.suffix(pyCandidates(modulePath)), true) ?? { kind: 'external' };
  }

  return {
    resolve(importer, rawLanguage, specifier) {
      const language = analysisLanguage(rawLanguage);
      if (language === 'python') return resolvePy(importer, specifier);
      if (language === 'typescript' || language === 'javascript') {
        return resolveJs(importer, specifier);
      }
      return { kind: 'external' };
    },
  };
}
