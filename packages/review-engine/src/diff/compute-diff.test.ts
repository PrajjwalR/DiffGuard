import { diffResultSchema } from '@ai-code-reviewer/shared';
import type { DiffHunk } from '@ai-code-reviewer/shared';
import { describe, expect, it } from 'vitest';
import { computeDiff } from './compute-diff.js';

const numbered = (count: number, prefix = 'line') =>
  Array.from({ length: count }, (_, i) => `${prefix} ${i + 1}`);
const text = (lines: string[]) => lines.join('\n') + '\n';

/** Renders hunks like `git diff` so expectations stay readable. */
function render(hunks: DiffHunk[]): string[] {
  return hunks.flatMap((hunk) => [
    `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
    ...hunk.lines.map(
      (line) =>
        `${line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}${line.content}`,
    ),
  ]);
}

describe('computeDiff', () => {
  it('always returns a result matching the shared schema', () => {
    const result = computeDiff({ original: 'a\nb\n', modified: 'a\nc\n', fileName: 'x.ts' });
    expect(() => diffResultSchema.parse(result)).not.toThrow();
  });

  it('reports no changes for identical input', () => {
    const result = computeDiff({ original: 'a\nb\n', modified: 'a\nb\n' });
    expect(result).toMatchObject({
      hasChanges: false,
      minimal: true,
      stats: { additions: 0, deletions: 0, hunks: 0 },
      hunks: [],
    });
  });

  it('treats line-ending-only differences as no change but reports both styles', () => {
    const result = computeDiff({ original: 'a\r\nb\r\n', modified: 'a\nb' });
    expect(result.hasChanges).toBe(false);
    expect(result.original).toEqual({ lineCount: 2, lineEnding: 'crlf', endsWithNewline: true });
    expect(result.modified).toEqual({ lineCount: 2, lineEnding: 'lf', endsWithNewline: false });
  });

  it('produces a modification hunk with context and correct line numbers', () => {
    const before = numbered(10);
    const after = [...before];
    after[4] = 'changed 5';
    const result = computeDiff({ original: text(before), modified: text(after) });

    expect(render(result.hunks)).toEqual([
      '@@ -2,7 +2,7 @@',
      ' line 2',
      ' line 3',
      ' line 4',
      '-line 5',
      '+changed 5',
      ' line 6',
      ' line 7',
      ' line 8',
    ]);
    const removed = result.hunks[0]?.lines.find((line) => line.type === 'removed');
    const added = result.hunks[0]?.lines.find((line) => line.type === 'added');
    expect(removed).toMatchObject({ oldLineNumber: 5, newLineNumber: null });
    expect(added).toMatchObject({ oldLineNumber: null, newLineNumber: 5 });
    expect(result.stats).toEqual({ additions: 1, deletions: 1, hunks: 1 });
  });

  it('keeps line numbers aligned after insertions shift the new side', () => {
    const before = numbered(6);
    const after = ['inserted', ...before];
    const result = computeDiff({ original: text(before), modified: text(after), contextLines: 1 });

    expect(render(result.hunks)).toEqual(['@@ -1,1 +1,2 @@', '+inserted', ' line 1']);
    const context = result.hunks[0]?.lines.find((line) => line.type === 'context');
    expect(context).toMatchObject({ content: 'line 1', oldLineNumber: 1, newLineNumber: 2 });
  });

  it('separates distant changes into hunks and merges nearby ones', () => {
    const before = numbered(30);
    const distant = [...before];
    distant[2] = 'x';
    distant[25] = 'y';
    expect(computeDiff({ original: text(before), modified: text(distant) }).hunks).toHaveLength(2);

    const nearby = [...before];
    nearby[2] = 'x';
    nearby[8] = 'y'; // gap of 5 unchanged lines <= 2 * 3 context → merged
    expect(computeDiff({ original: text(before), modified: text(nearby) }).hunks).toHaveLength(1);
  });

  it('honours contextLines: 0', () => {
    const result = computeDiff({ original: 'a\nb\nc\n', modified: 'a\nB\nc\n', contextLines: 0 });
    expect(render(result.hunks)).toEqual(['@@ -2,1 +2,1 @@', '-b', '+B']);
  });

  it('uses unified-diff start convention for pure insertions and deletions', () => {
    const inserted = computeDiff({ original: 'a\nb\n', modified: 'a\nx\nb\n', contextLines: 0 });
    expect(render(inserted.hunks)).toEqual(['@@ -1,0 +2,1 @@', '+x']);

    const deleted = computeDiff({ original: 'a\nx\nb\n', modified: 'a\nb\n', contextLines: 0 });
    expect(render(deleted.hunks)).toEqual(['@@ -2,1 +1,0 @@', '-x']);
  });

  it('handles an added file (empty original)', () => {
    const result = computeDiff({ original: '', modified: 'a\nb\n' });
    expect(render(result.hunks)).toEqual(['@@ -0,0 +1,2 @@', '+a', '+b']);
    expect(result.original.lineCount).toBe(0);
  });

  it('handles a deleted file (empty modified)', () => {
    const result = computeDiff({ original: 'a\nb\n', modified: '' });
    expect(render(result.hunks)).toEqual(['@@ -1,2 +0,0 @@', '-a', '-b']);
  });

  it('handles both versions empty', () => {
    expect(computeDiff({ original: '', modified: '' })).toMatchObject({
      hasChanges: false,
      hunks: [],
    });
  });

  it('detects language from fileName unless one is given', () => {
    expect(computeDiff({ original: '', modified: '', fileName: 'a.py' }).language).toBe('python');
    expect(
      computeDiff({ original: '', modified: '', fileName: 'a.py', language: 'starlark' }).language,
    ).toBe('starlark');
    expect(computeDiff({ original: '', modified: '' })).toMatchObject({
      fileName: null,
      language: null,
    });
  });

  it('falls back to a non-minimal block replacement when the edit limit is exceeded', () => {
    const before = ['keep top', 'a', 'b', 'c', 'keep bottom'];
    const after = ['keep top', 'x', 'b', 'y', 'keep bottom'];
    const result = computeDiff(
      { original: text(before), modified: text(after), contextLines: 1 },
      { maxEditLength: 1 },
    );

    expect(result.minimal).toBe(false);
    expect(render(result.hunks)).toEqual([
      '@@ -1,5 +1,5 @@',
      ' keep top',
      '-a',
      '-b',
      '-c',
      '+x',
      '+b',
      '+y',
      ' keep bottom',
    ]);
    expect(() => diffResultSchema.parse(result)).not.toThrow();
  });

  it('stays within a bounded time for large, completely different inputs', () => {
    const started = performance.now();
    const result = computeDiff({
      original: text(numbered(10_000, 'old')),
      modified: text(numbered(10_000, 'new')),
    });
    expect(result.minimal).toBe(false);
    expect(result.stats).toEqual({ additions: 10_000, deletions: 10_000, hunks: 1 });
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
