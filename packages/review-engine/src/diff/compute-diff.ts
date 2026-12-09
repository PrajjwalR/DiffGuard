import { COMPARE_LIMITS } from '@ai-code-reviewer/shared';
import type { DiffLine, DiffResult } from '@ai-code-reviewer/shared';
import { diffArrays } from 'diff';
import { buildHunks } from './build-hunks.js';
import { detectLanguage } from './language.js';
import { splitLines } from './split-lines.js';
import { withWordChanges } from './word-changes.js';

export interface ComputeDiffInput {
  original: string;
  modified: string;
  fileName?: string | undefined;
  language?: string | undefined;
  contextLines?: number | undefined;
  /** Add character-level `changes` to modified lines (see `withWordChanges`). */
  wordDiff?: boolean | undefined;
}

export interface ComputeDiffOptions {
  /**
   * Upper bound on edits for the minimal (Myers) diff. The algorithm is
   * synchronous and its cost grows roughly with the square of this value, so
   * it bounds worst-case CPU time per request (~150 ms at 2000 for 10k-line
   * inputs). Beyond it, the engine falls back to a block replacement.
   */
  maxEditLength?: number;
}

const DEFAULT_MAX_EDIT_LENGTH = 2000;

type LineChange = { kind: 'equal' | 'removed' | 'added'; lines: readonly string[] };

/** Minimal line diff, or `undefined` if it needs more than `maxEditLength` edits. */
function minimalChanges(
  oldLines: string[],
  newLines: string[],
  maxEditLength: number,
): LineChange[] | undefined {
  const changes = diffArrays(oldLines, newLines, { maxEditLength });
  if (!changes) return undefined;
  return changes.map((change) => ({
    kind: change.added ? 'added' : change.removed ? 'removed' : 'equal',
    lines: change.value,
  }));
}

/**
 * Fallback for very large changes: keep the common prefix and suffix, and
 * treat everything between them as removed-then-added. Correct but not minimal.
 */
function blockReplacementChanges(oldLines: string[], newLines: string[]): LineChange[] {
  let prefix = 0;
  const maxPrefix = Math.min(oldLines.length, newLines.length);
  while (prefix < maxPrefix && oldLines[prefix] === newLines[prefix]) prefix++;

  let suffix = 0;
  const maxSuffix = maxPrefix - prefix;
  while (
    suffix < maxSuffix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const changes: LineChange[] = [
    { kind: 'equal', lines: oldLines.slice(0, prefix) },
    { kind: 'removed', lines: oldLines.slice(prefix, oldLines.length - suffix) },
    { kind: 'added', lines: newLines.slice(prefix, newLines.length - suffix) },
    { kind: 'equal', lines: oldLines.slice(oldLines.length - suffix) },
  ];
  return changes.filter((change) => change.lines.length > 0);
}

function toDiffLines(changes: readonly LineChange[]): DiffLine[] {
  const result: DiffLine[] = [];
  let oldLineNumber = 1;
  let newLineNumber = 1;
  for (const change of changes) {
    for (const content of change.lines) {
      if (change.kind === 'equal') {
        result.push({ type: 'context', content, oldLineNumber, newLineNumber });
        oldLineNumber++;
        newLineNumber++;
      } else if (change.kind === 'removed') {
        result.push({ type: 'removed', content, oldLineNumber, newLineNumber: null });
        oldLineNumber++;
      } else {
        result.push({ type: 'added', content, oldLineNumber: null, newLineNumber });
        newLineNumber++;
      }
    }
  }
  return result;
}

/**
 * Computes a structured, line-based diff between two versions of a file.
 * Input is assumed to be validated (see `compareRequestSchema`).
 */
export function computeDiff(input: ComputeDiffInput, options: ComputeDiffOptions = {}): DiffResult {
  const contextLines = input.contextLines ?? COMPARE_LIMITS.defaultContextLines;
  const original = splitLines(input.original);
  const modified = splitLines(input.modified);

  const exact = minimalChanges(
    original.lines,
    modified.lines,
    options.maxEditLength ?? DEFAULT_MAX_EDIT_LENGTH,
  );
  const changes = exact ?? blockReplacementChanges(original.lines, modified.lines);
  const lineDiff = toDiffLines(changes);
  const lines = input.wordDiff ? withWordChanges(lineDiff) : lineDiff;
  const hunks = buildHunks(lines, contextLines);

  const additions = lines.filter((line) => line.type === 'added').length;
  const deletions = lines.filter((line) => line.type === 'removed').length;
  const fileName = input.fileName ?? null;

  return {
    fileName,
    language: input.language ?? (fileName ? detectLanguage(fileName) : null),
    hasChanges: additions > 0 || deletions > 0,
    minimal: exact !== undefined,
    contextLines,
    original: {
      lineCount: original.lines.length,
      lineEnding: original.lineEnding,
      endsWithNewline: original.endsWithNewline,
    },
    modified: {
      lineCount: modified.lines.length,
      lineEnding: modified.lineEnding,
      endsWithNewline: modified.endsWithNewline,
    },
    stats: { additions, deletions, hunks: hunks.length },
    hunks,
  };
}
