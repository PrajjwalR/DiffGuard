import { detectLanguage, normalizeContextPath } from '@ai-code-reviewer/shared';
import type {
  ChangedSymbol,
  ContextFile,
  ContextFileRole,
  ContextRelationship,
  ContextSummary,
  DiffResult,
  PreparedContextFile,
  RelationshipKind,
} from '@ai-code-reviewer/shared';
import { splitLines } from '../diff/split-lines.js';
import { analyzeFile, findWordLines } from './analyze-file.js';
import { findChangedSymbols } from './changed-symbols.js';
import { createResolver } from './resolve-import.js';
import type { ImportResolution } from './resolve-import.js';
import type { FileAnalysis, ImportRef } from './types.js';

export interface PrepareContextInput {
  /** The changed file's name as submitted (may be null). */
  fileName: string | null;
  original: string;
  modified: string;
  /** Diff of the changed file; its `language` is used for the changed file. */
  diff: DiffResult;
  /** Already validated against `contextFilesSchema` (normalized, unique, within limits). */
  context: readonly ContextFile[];
}

/** A context file as it is placed in the prompt. */
export interface PromptContextFile {
  path: string;
  language: string | null;
  role: ContextFileRole;
  inclusion: 'full' | 'excerpt';
  reason: string;
  lines: readonly string[];
  /** 1-based inclusive line ranges shown to the model (the whole file when `full`). */
  ranges: readonly (readonly [number, number])[];
}

export interface PreparedContext {
  summary: ContextSummary;
  /** Included files in prompt order (most relevant first). */
  promptFiles: PromptContextFile[];
}

/** Files above this size are sent as excerpts around the relevant lines, when there are any. */
export const EXCERPT_MIN_CHARS = 12_000;
/** Lines of surrounding code kept around each relevant line in an excerpt. */
export const EXCERPT_RADIUS = 15;
/** A related declaration longer than this is shown around its first lines only. */
const MAX_DECLARATION_LINES = 200;

const RELATIONSHIP_SCORE: Readonly<Record<RelationshipKind, number>> = {
  references_changed_symbol: 100,
  imports_changed_file: 90,
  tests_changed_file: 80,
  imported_by_changed_file: 70,
  name_match: 40,
  related_via_import: 30,
};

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

function roleOf(path: string, language: string | null): ContextFileRole {
  const lower = path.toLowerCase();
  const baseName = lower.split('/').pop() ?? lower;
  if (
    /(^|\/)(__tests__|tests?|spec)\//.test(lower) ||
    /\.(test|spec)\.[^.]+$/.test(baseName) ||
    /^test_.*\.py$/.test(baseName) ||
    /_test\.(py|go)$/.test(baseName)
  ) {
    return 'test';
  }
  if (
    baseName.endsWith('.d.ts') ||
    baseName.endsWith('.pyi') ||
    /^(types?|interfaces?)\.[a-z]+$/.test(baseName)
  ) {
    return 'types';
  }
  if (language === null || NON_CODE_LANGUAGES.has(language)) return 'other';
  return 'source';
}

/** File name without directories or extensions, e.g. `price` for `src/price.test.ts`. */
const stemOf = (path: string) =>
  (path.split('/').pop() ?? path)
    .replace(/^test_/, '')
    .split('.')[0]
    ?.replace(/_test$/, '') ?? '';

function formatLines(lines: readonly number[]): string {
  if (lines.length === 0) return '';
  const shown = lines.slice(0, 5).join(', ');
  return lines.length > 5
    ? ` (lines ${shown}, …)`
    : ` (line${lines.length > 1 ? 's' : ''} ${shown})`;
}

/** How a file is linked, one step removed, to a directly related file. */
interface Via {
  path: string;
  direction: 'imported_by' | 'imports';
}

function describe(relationship: ContextRelationship, via: Via | null): string {
  const symbol = relationship.symbol ? `\`${relationship.symbol}\`` : null;
  const lines = formatLines(relationship.lines);
  switch (relationship.kind) {
    case 'references_changed_symbol':
      return `Uses the changed ${symbol ?? 'code'}${lines}`;
    case 'imports_changed_file':
      return `Imports the changed file${lines}`;
    case 'tests_changed_file':
      return 'Test file for the changed code';
    case 'imported_by_changed_file':
      return `Imported by the changed file${symbol ? ` for ${symbol}` : ''}`;
    case 'name_match':
      return `Mentions ${symbol ?? 'a changed name'}${lines}, but no import of the changed file was found`;
    case 'related_via_import':
      return via?.direction === 'imports'
        ? `Imports ${via.path}${lines}, which is related to the change`
        : `Imported by ${via?.path ?? 'a related file'}, which is related to the change`;
  }
}

/** Merges 1-based inclusive ranges after clamping them to the file. */
function mergeRanges(ranges: [number, number][], lineCount: number): [number, number][] {
  const sorted = ranges
    .map(([start, end]): [number, number] => [Math.max(1, start), Math.min(lineCount, end)])
    .filter(([start, end]) => start <= end)
    .sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1] + 1) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  return merged;
}

interface WorkingFile {
  input: ContextFile;
  language: string | null;
  role: ContextFileRole;
  lines: string[];
  analysis: FileAnalysis;
  relationships: ContextRelationship[];
  /** Declaration ranges the changed file imports from this file. */
  importedDeclarationRanges: [number, number][];
  /** The directly related file this one is linked to (for `related_via_import`). */
  via: Via | null;
  duplicateOf: string | null;
}

/**
 * Prepares user-supplied context for a review, before and independently of
 * any AI provider: analyzes each file, finds relationships with the changed
 * file, ranks files by relevance, excludes files with no detectable link, and
 * excerpts large files around the relevant lines. Every decision is reported
 * in the summary so nothing is silently dropped.
 */
export function prepareContext(input: PrepareContextInput): PreparedContext {
  const changedPath = input.fileName ? normalizeContextPath(input.fileName) : null;
  const changedLanguage = input.diff.language;
  const changedModified = analyzeFile(changedPath ?? '', changedLanguage, input.modified);
  const changedOriginal = analyzeFile(changedPath ?? '', changedLanguage, input.original);
  const changedSymbols: ChangedSymbol[] = changedModified.analyzed
    ? findChangedSymbols(input.diff, changedOriginal.declarations, changedModified.declarations)
    : [];

  const resolver = createResolver([
    ...(changedPath ? [changedPath] : []),
    ...input.context.map((file) => file.path),
  ]);

  /** Python `from . import a, b` imports modules `a` and `b`: resolve each one. */
  const resolveAll = (importer: string | null, language: string | null, ref: ImportRef) => {
    if (language === 'python' && /^\.+$/.test(ref.specifier)) {
      return ref.bindings.map((binding) =>
        resolver.resolve(importer, language, `${ref.specifier}${binding.imported}`),
      );
    }
    return [resolver.resolve(importer, language, ref.specifier)];
  };

  const seenContent = new Map<string, string>();
  const files: WorkingFile[] = input.context.map((file) => {
    const language = detectLanguage(file.path);
    const duplicateOf = seenContent.get(file.content) ?? null;
    if (!duplicateOf) seenContent.set(file.content, file.path);
    return {
      input: file,
      language,
      role: roleOf(file.path, language),
      lines: splitLines(file.content).lines,
      analysis: duplicateOf
        ? analyzeFile(file.path, null, '')
        : analyzeFile(file.path, language, file.content),
      relationships: [],
      importedDeclarationRanges: [],
      via: null,
      duplicateOf,
    };
  });
  const byPath = new Map(files.map((file) => [file.input.path, file]));

  // The changed file's own imports: which supplied files it depends on, and which are missing.
  const unresolvedImports = new Set<string>();
  for (const ref of changedModified.imports) {
    resolveAll(changedPath, changedLanguage, ref).forEach((resolution: ImportResolution) => {
      if (resolution.kind === 'missing') unresolvedImports.add(ref.specifier);
      if (resolution.kind !== 'supplied') return;
      const target = byPath.get(resolution.path);
      if (!target || target.duplicateOf) return;
      const names = ref.bindings.map((b) => b.imported).filter((name) => name !== '*');
      const declarations = target.analysis.declarations.filter((d) => names.includes(d.name));
      target.relationships.push({
        kind: 'imported_by_changed_file',
        symbol: names.length > 0 ? names.join(', ') : null,
        lines: declarations.map((d) => d.startLine),
      });
      target.importedDeclarationRanges.push(
        ...declarations.map((d): [number, number] => [
          d.startLine,
          Math.min(d.endLine, d.startLine + MAX_DECLARATION_LINES - 1),
        ]),
      );
    });
  }

  // Each context file: does it import the changed file, use changed symbols, or test them?
  const importEdges: { from: string; to: string; line: number }[] = [];
  const changedStem = changedPath ? stemOf(changedPath) : null;
  for (const file of files) {
    if (file.duplicateOf) continue;
    const { analysis } = file;
    const bindingsFromChanged: ImportRef['bindings'] = [];
    for (const ref of analysis.imports) {
      for (const resolution of resolveAll(file.input.path, file.language, ref)) {
        if (resolution.kind !== 'supplied') continue;
        if (resolution.path === changedPath) {
          bindingsFromChanged.push(...ref.bindings);
          const names = ref.bindings.map((b) => b.imported).filter((name) => name !== '*');
          file.relationships.push({
            kind: 'imports_changed_file',
            symbol: names.length > 0 ? names.join(', ') : null,
            lines: [ref.line],
          });
        } else {
          importEdges.push({ from: file.input.path, to: resolution.path, line: ref.line });
        }
      }
    }
    const importsChanged = file.relationships.some((r) => r.kind === 'imports_changed_file');
    const declaresItself = new Set(analysis.declarations.map((d) => d.name));

    for (const symbol of changedSymbols) {
      let lines: number[] = [];
      let kind: RelationshipKind = 'name_match';
      if (importsChanged) {
        const locals = bindingsFromChanged
          .filter((b) => b.imported === symbol.name || b.imported === '*')
          .map((b) => (b.imported === '*' ? symbol.name : b.local));
        lines = [...new Set(locals.flatMap((local) => analysis.references.get(local) ?? []))].sort(
          (a, b) => a - b,
        );
        kind = 'references_changed_symbol';
      } else if (analysis.analyzed) {
        if (!declaresItself.has(symbol.name))
          lines = [...(analysis.references.get(symbol.name) ?? [])];
      } else {
        lines = findWordLines(file.input.content, symbol.name);
      }
      if (lines.length > 0) file.relationships.push({ kind, symbol: symbol.name, lines });
    }

    const isLinked = file.relationships.some((r) => r.kind !== 'imported_by_changed_file');
    const stemMatches = changedStem !== null && stemOf(file.input.path) === changedStem;
    if (file.role === 'test' && (isLinked || stemMatches)) {
      file.relationships.push({ kind: 'tests_changed_file', symbol: null, lines: [] });
    }
  }

  // One step further, both ways: files a directly related file imports (e.g. a caller's
  // types), and files that import a directly related file (downstream consumers).
  const isDirect = (file: WorkingFile | undefined) =>
    file !== undefined &&
    file.relationships.some((r) => r.kind !== 'name_match' && r.kind !== 'related_via_import');
  const direct = new Set(files.filter(isDirect));
  const linkOneStep = (file: WorkingFile | undefined, via: Via, lines: number[]) => {
    if (!file || file.duplicateOf || file.relationships.length > 0) return;
    file.via = via;
    file.relationships.push({ kind: 'related_via_import', symbol: null, lines });
  };
  for (const edge of importEdges) {
    const importer = byPath.get(edge.from);
    const target = byPath.get(edge.to);
    if (importer && direct.has(importer)) {
      linkOneStep(target, { path: edge.from, direction: 'imported_by' }, []);
    }
    if (target && direct.has(target)) {
      linkOneStep(importer, { path: edge.to, direction: 'imports' }, [edge.line]);
    }
  }

  // Inclusion decisions.
  const canJudgeRelevance = changedPath !== null || changedSymbols.length > 0;
  const decided = files.map((file, order) => {
    const score = Math.max(0, ...file.relationships.map((r) => RELATIONSHIP_SCORE[r.kind]));
    const ranked = [...file.relationships].sort(
      (a, b) => RELATIONSHIP_SCORE[b.kind] - RELATIONSHIP_SCORE[a.kind],
    );
    let inclusion: PreparedContextFile['inclusion'];
    let reason: string;
    let ranges: [number, number][] = [[1, file.lines.length]];

    if (file.duplicateOf) {
      inclusion = 'excluded';
      reason = `Same content as ${file.duplicateOf}, which is already included.`;
    } else if (file.lines.length === 0) {
      inclusion = 'excluded';
      reason = 'The file is empty.';
    } else if (file.relationships.length > 0) {
      inclusion = 'full';
      reason = `${ranked
        .slice(0, 2)
        .map((r) => describe(r, file.via))
        .join('; ')}.`;
      const hints = file.relationships.flatMap((r) => r.lines);
      if (file.input.content.length > EXCERPT_MIN_CHARS && hints.length > 0) {
        const excerpt = mergeRanges(
          [
            ...hints.map((line): [number, number] => [
              line - EXCERPT_RADIUS,
              line + EXCERPT_RADIUS,
            ]),
            ...file.importedDeclarationRanges,
          ],
          file.lines.length,
        );
        const shown = excerpt.reduce((sum, [start, end]) => sum + end - start + 1, 0);
        if (shown < file.lines.length * 0.8) {
          inclusion = 'excerpt';
          ranges = excerpt;
          reason += ' Large file: only the relevant regions were sent.';
        }
      }
    } else if (file.analysis.analyzed && canJudgeRelevance) {
      inclusion = 'excluded';
      reason =
        'No import of, or reference to, the changed code was found in this file, so it was not sent.';
    } else {
      inclusion = 'full';
      reason = `Included as supplied: relationships could not be analyzed for ${
        file.language ?? 'this file type'
      }.`;
    }
    return { file, order, score, inclusion, reason, ranges };
  });

  decided.sort(
    (a, b) =>
      Number(a.inclusion === 'excluded') - Number(b.inclusion === 'excluded') ||
      b.score - a.score ||
      a.order - b.order,
  );

  const promptFiles: PromptContextFile[] = decided
    .filter((d) => d.inclusion !== 'excluded')
    .map((d) => ({
      path: d.file.input.path,
      language: d.file.language,
      role: d.file.role,
      inclusion: d.inclusion === 'excerpt' ? 'excerpt' : 'full',
      reason: d.reason,
      lines: d.file.lines,
      ranges: d.ranges,
    }));

  const includedChars = promptFiles.reduce(
    (sum, file) =>
      sum +
      file.ranges.reduce(
        (rangeSum, [start, end]) =>
          rangeSum + file.lines.slice(start - 1, end).reduce((s, line) => s + line.length + 1, 0),
        0,
      ),
    0,
  );

  const summary: ContextSummary = {
    changedFile: {
      path: changedPath,
      language: changedLanguage,
      analyzed: changedModified.analyzed,
      changedSymbols,
    },
    files: decided.map((d) => ({
      path: d.file.input.path,
      language: d.file.language,
      role: d.file.role,
      chars: d.file.input.content.length,
      lines: d.file.lines.length,
      analyzed: d.file.analysis.analyzed,
      inclusion: d.inclusion,
      reason: d.reason,
      relationships: d.file.relationships,
    })),
    unresolvedImports: [...unresolvedImports],
    totals: {
      suppliedFiles: files.length,
      includedFiles: promptFiles.length,
      excerptedFiles: promptFiles.filter((f) => f.inclusion === 'excerpt').length,
      excludedFiles: files.length - promptFiles.length,
      suppliedChars: files.reduce((sum, f) => sum + f.input.content.length, 0),
      includedChars,
    },
  };

  return { summary, promptFiles };
}
