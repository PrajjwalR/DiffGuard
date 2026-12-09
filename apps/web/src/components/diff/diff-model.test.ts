import type { DiffResult } from '@ai-code-reviewer/shared';
import { describe, expect, it } from 'vitest';
import { buildDiffBlocks, hunkLabel, splitPairs } from './diff-model';

const modified = Array.from({ length: 12 }, (_, i) =>
  i === 5 ? 'function total() {' : `line ${i + 1}`,
).join('\n');

/** One change at line 7 (old 7 removed, new 7 added) with 1 line of context. */
const RESULT: DiffResult = {
  fileName: 'a.ts',
  language: 'typescript',
  hasChanges: true,
  minimal: true,
  contextLines: 1,
  original: { lineCount: 12, lineEnding: 'lf', endsWithNewline: false },
  modified: { lineCount: 12, lineEnding: 'lf', endsWithNewline: false },
  stats: { additions: 1, deletions: 1, hunks: 1 },
  hunks: [
    {
      oldStart: 6,
      oldLines: 3,
      newStart: 6,
      newLines: 3,
      lines: [
        { type: 'context', content: 'function total() {', oldLineNumber: 6, newLineNumber: 6 },
        { type: 'removed', content: 'old 7', oldLineNumber: 7, newLineNumber: null },
        { type: 'added', content: 'line 7', oldLineNumber: null, newLineNumber: 7 },
        { type: 'context', content: 'line 8', oldLineNumber: 8, newLineNumber: 8 },
      ],
    },
  ],
};

describe('buildDiffBlocks', () => {
  it('fills the unchanged stretches before and after hunks, with both line numbers', () => {
    const blocks = buildDiffBlocks(RESULT, modified);
    expect(blocks.map((b) => b.kind)).toEqual(['gap', 'hunk', 'gap']);
    const [before, , after] = blocks;
    expect(
      before?.kind === 'gap' && before.lines.map((l) => [l.oldLineNumber, l.newLineNumber]),
    ).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
      [4, 4],
      [5, 5],
    ]);
    expect(after?.kind === 'gap' && after.lines.map((l) => l.content)).toEqual([
      'line 9',
      'line 10',
      'line 11',
      'line 12',
    ]);
  });

  it('shows only hunks when the compared text is unavailable', () => {
    expect(buildDiffBlocks(RESULT, null).map((b) => b.kind)).toEqual(['hunk']);
  });
});

describe('splitPairs', () => {
  it('pairs removed with added lines and repeats context on both sides', () => {
    const pairs = splitPairs(RESULT.hunks[0]?.lines ?? []);
    expect(pairs.map(([l, r]) => [l?.content ?? null, r?.content ?? null])).toEqual([
      ['function total() {', 'function total() {'],
      ['old 7', 'line 7'],
      ['line 8', 'line 8'],
    ]);
  });
});

describe('hunkLabel', () => {
  it('names the nearest declaration above the first change', () => {
    const hunk = RESULT.hunks[0];
    expect(hunk && hunkLabel(hunk, modified.split('\n'))).toBe('total');
  });
});
