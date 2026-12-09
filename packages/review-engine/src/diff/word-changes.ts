import type { DiffLine, LineChange } from '@ai-code-reviewer/shared';
import { diffWordsWithSpace } from 'diff';

/** Longer lines are not word-diffed: the cost grows with line length and the result is rarely readable. */
export const MAX_WORD_DIFF_LINE_LENGTH = 1_000;
/**
 * Below this share of unchanged characters a pair is treated as a rewrite: the
 * whole line is already marked as changed, so in-line marks would only add noise.
 */
const MIN_SHARED_RATIO = 0.4;

/** Joins ranges that touch or are separated only by whitespace, so a changed phrase reads as one mark. */
function merge(ranges: LineChange[], text: string): LineChange[] {
  const merged: LineChange[] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && text.slice(last.end, range.start).trim() === '') {
      last.end = Math.max(last.end, range.end);
    } else merged.push({ ...range });
  }
  return merged;
}

/** Changed ranges for one removed/added pair, or `null` if it is a rewrite or too long. */
export function wordChanges(
  removed: string,
  added: string,
): { removed: LineChange[]; added: LineChange[] } | null {
  if (removed.length > MAX_WORD_DIFF_LINE_LENGTH || added.length > MAX_WORD_DIFF_LINE_LENGTH) {
    return null;
  }
  const parts = diffWordsWithSpace(removed, added);
  const out = { removed: [] as LineChange[], added: [] as LineChange[] };
  let oldOffset = 0;
  let newOffset = 0;
  let shared = 0;
  for (const part of parts) {
    const length = part.value.length;
    if (part.removed) {
      out.removed.push({ start: oldOffset, end: oldOffset + length });
      oldOffset += length;
    } else if (part.added) {
      out.added.push({ start: newOffset, end: newOffset + length });
      newOffset += length;
    } else {
      shared += part.value.trim().length;
      oldOffset += length;
      newOffset += length;
    }
  }
  const longest = Math.max(removed.trim().length, added.trim().length, 1);
  if (shared / longest < MIN_SHARED_RATIO) return null;
  return { removed: merge(out.removed, removed), added: merge(out.added, added) };
}

/**
 * Adds `changes` to removed/added lines. Within each run of removed lines
 * followed by added lines, the i-th removed line is paired with the i-th added
 * line, the same pairing a side-by-side view uses. Unpaired lines get none.
 */
export function withWordChanges(lines: readonly DiffLine[]): DiffLine[] {
  const result = [...lines];
  let i = 0;
  while (i < result.length) {
    if (result[i]?.type !== 'removed') {
      i++;
      continue;
    }
    const removedStart = i;
    while (result[i]?.type === 'removed') i++;
    const addedStart = i;
    while (result[i]?.type === 'added') i++;
    const pairs = Math.min(addedStart - removedStart, i - addedStart);
    for (let p = 0; p < pairs; p++) {
      const removed = result[removedStart + p];
      const added = result[addedStart + p];
      if (removed?.type !== 'removed' || added?.type !== 'added') continue;
      const changes = wordChanges(removed.content, added.content);
      if (!changes) continue;
      if (changes.removed.length > 0) {
        result[removedStart + p] = { ...removed, changes: changes.removed };
      }
      if (changes.added.length > 0) result[addedStart + p] = { ...added, changes: changes.added };
    }
  }
  return result;
}
