import type { DiffHunk, DiffLine } from '@ai-code-reviewer/shared';

/**
 * Groups a full line-by-line diff into hunks: each change plus up to
 * `contextLines` unchanged lines on either side. Changes whose context would
 * touch or overlap are merged into one hunk, as in `git diff`.
 */
export function buildHunks(lines: readonly DiffLine[], contextLines: number): DiffHunk[] {
  const changedIndexes: number[] = [];
  lines.forEach((line, index) => {
    if (line.type !== 'context') changedIndexes.push(index);
  });
  if (changedIndexes.length === 0) return [];

  // Determine [start, end] index ranges, merging ranges that touch.
  const ranges: { start: number; end: number }[] = [];
  for (const index of changedIndexes) {
    const start = Math.max(0, index - contextLines);
    const end = Math.min(lines.length - 1, index + contextLines);
    const previous = ranges[ranges.length - 1];
    if (previous && start <= previous.end + 1) {
      previous.end = Math.max(previous.end, end);
    } else {
      ranges.push({ start, end });
    }
  }

  // Running counts of old/new lines before each index, for unified-diff headers.
  const oldBefore: number[] = [];
  const newBefore: number[] = [];
  let oldCount = 0;
  let newCount = 0;
  for (const line of lines) {
    oldBefore.push(oldCount);
    newBefore.push(newCount);
    if (line.oldLineNumber !== null) oldCount++;
    if (line.newLineNumber !== null) newCount++;
  }

  return ranges.map(({ start, end }) => {
    const hunkLines = lines.slice(start, end + 1);
    const oldLines = hunkLines.filter((line) => line.oldLineNumber !== null).length;
    const newLines = hunkLines.filter((line) => line.newLineNumber !== null).length;
    const oldOffset = oldBefore[start] ?? 0;
    const newOffset = newBefore[start] ?? 0;
    return {
      oldStart: oldLines > 0 ? oldOffset + 1 : oldOffset,
      oldLines,
      newStart: newLines > 0 ? newOffset + 1 : newOffset,
      newLines,
      lines: hunkLines,
    };
  });
}
