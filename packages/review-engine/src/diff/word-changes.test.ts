import { describe, expect, it } from 'vitest';
import { computeDiff } from './compute-diff.js';
import { MAX_WORD_DIFF_LINE_LENGTH, wordChanges } from './word-changes.js';

const text = (...rows: string[]) => `${rows.join('\n')}\n`;

describe('wordChanges', () => {
  it('marks only the words that changed, on each side', () => {
    const old = 'return price * (1 - percent / 100);';
    const updated = 'return price * (percent / 100);';
    const result = wordChanges(old, updated);
    expect(result?.added).toEqual([]);
    expect(result?.removed.map(({ start, end }) => old.slice(start, end)).join('')).toBe('1 - ');
  });

  it('marks replacements on both sides', () => {
    const old = 'throw new RangeError(`Invalid discount`);';
    const updated = 'throw new Error(`Invalid discount`);';
    const result = wordChanges(old, updated);
    expect(result?.removed.map(({ start, end }) => old.slice(start, end))).toEqual(['RangeError']);
    expect(result?.added.map(({ start, end }) => updated.slice(start, end))).toEqual(['Error']);
  });

  it('marks a changed phrase as one range, not word by word', () => {
    const old = 'throw new Error(`Invalid discount: ${percent}`);';
    const updated = 'throw new Error(`Discount must be positive: ${percent}`);';
    const result = wordChanges(old, updated);
    expect(result?.added.map(({ start, end }) => updated.slice(start, end))).toEqual([
      'Discount must be positive',
    ]);
  });

  it('treats a whole-line rewrite as no in-line change', () => {
    expect(wordChanges('const total = items.length;', 'return fetchUser(id);')).toBeNull();
  });

  it('skips very long lines', () => {
    const long = 'x '.repeat(MAX_WORD_DIFF_LINE_LENGTH);
    expect(wordChanges(long, `${long}y`)).toBeNull();
  });
});

describe('computeDiff with wordDiff', () => {
  const original = text('a', 'if (x < 0 || x > 100) {', 'b', 'old one', 'old two');
  const modified = text('a', 'if (x < 0) {', 'b', 'old one!', 'brand new line', 'extra');

  it('adds changes only when requested, leaving the default output unchanged', () => {
    const plain = computeDiff({ original, modified });
    const lines = plain.hunks.flatMap((h) => h.lines);
    expect(lines.some((line) => 'changes' in line)).toBe(false);
  });

  it('pairs removed and added lines in order and annotates them', () => {
    const lines = computeDiff({ original, modified, wordDiff: true }).hunks.flatMap((h) => h.lines);
    const byContent = (content: string) => lines.find((line) => line.content === content);
    const removedIf = byContent('if (x < 0 || x > 100) {');
    expect(removedIf).toMatchObject({ type: 'removed', changes: [{ start: 9, end: 20 }] });
    expect(byContent('if (x < 0) {')).not.toHaveProperty('changes');
    expect(byContent('old one!')).toMatchObject({ type: 'added', changes: [{ start: 7, end: 8 }] });
    // An added line with no removed partner gets no in-line marks.
    expect(byContent('extra')).not.toHaveProperty('changes');
  });
});
