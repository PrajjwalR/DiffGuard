import type { DiffResult } from '@ai-code-reviewer/shared';
import { splitLines } from '../../diff/split-lines.js';

/** Section tags used by `review-v1`. */
export const SECTION_TAGS: readonly string[] = ['original_file', 'modified_file', 'diff'];

/**
 * Neutralizes our own section closing tags inside submitted code, so content
 * cannot appear to end its section early. Everything else is passed verbatim.
 */
export function escapeSectionTags(text: string, tags: readonly string[] = SECTION_TAGS): string {
  return tags.reduce((result, tag) => result.replaceAll(`</${tag}>`, `<\\/${tag}>`), text);
}

/**
 * Renders code with 1-based line numbers. Uses the diff engine's own line
 * splitting, so numbers here always match the diff and finding validation.
 */
export function numberedListing(text: string, tags: readonly string[] = SECTION_TAGS): string {
  const { lines } = splitLines(text);
  return numberedLines(lines, [[1, lines.length]], tags);
}

/**
 * Renders only the given 1-based inclusive ranges of `lines`, keeping their
 * real line numbers and marking every omitted stretch explicitly.
 */
export function numberedLines(
  lines: readonly string[],
  ranges: readonly (readonly [number, number])[],
  tags: readonly string[] = SECTION_TAGS,
): string {
  if (lines.length === 0) return '(empty)';
  const width = String(lines.length).length;
  const out: string[] = [];
  let next = 1;
  for (const [start, end] of ranges) {
    if (start > next) out.push(`… (lines ${next}–${start - 1} not shown)`);
    for (let line = start; line <= end; line++) {
      out.push(
        `${String(line).padStart(width)} | ${escapeSectionTags(lines[line - 1] ?? '', tags)}`,
      );
    }
    next = end + 1;
  }
  if (next <= lines.length) out.push(`… (lines ${next}–${lines.length} not shown)`);
  return out.join('\n');
}

/** Unified diff with explicit old/new line numbers on every line. */
export function renderDiff(diff: DiffResult, tags: readonly string[] = SECTION_TAGS): string {
  if (!diff.hasChanges) return '(no line changes)';
  return diff.hunks
    .flatMap((hunk) => [
      `@@ original ${hunk.oldStart},${hunk.oldLines} → modified ${hunk.newStart},${hunk.newLines} @@`,
      ...hunk.lines.map((line) => {
        const oldNo = line.oldLineNumber === null ? '' : String(line.oldLineNumber);
        const newNo = line.newLineNumber === null ? '' : String(line.newLineNumber);
        const marker = line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' ';
        return `${marker} ${oldNo.padStart(5)} ${newNo.padStart(5)} | ${escapeSectionTags(line.content, tags)}`;
      }),
    ])
    .join('\n');
}
