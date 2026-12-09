import { splitLines } from '@ai-code-reviewer/shared';
import type { DiffHunk, DiffLine, DiffResult } from '@ai-code-reviewer/shared';

/**
 * Presentation only: arranges the server's hunks for display and fills the
 * unchanged stretches between them from the compared text, so they can be
 * expanded. No diffing happens here; line numbers come from the server and
 * `splitLines` is the same function the engine uses.
 */
export type DiffBlock =
  { kind: 'hunk'; hunk: DiffHunk; index: number } | { kind: 'gap'; id: string; lines: DiffLine[] };

/** First line number a hunk covers on one side (unified-diff headers use the previous line when empty). */
const firstLine = (start: number, count: number) => (count > 0 ? start : start + 1);
const nextLine = (start: number, count: number) => (count > 0 ? start + count : start + 1);

function contextLines(
  modifiedLines: readonly string[],
  fromNew: number,
  toNew: number,
  fromOld: number,
): DiffLine[] {
  const lines: DiffLine[] = [];
  for (let n = fromNew; n <= toNew; n++) {
    lines.push({
      type: 'context',
      content: modifiedLines[n - 1] ?? '',
      oldLineNumber: fromOld + (n - fromNew),
      newLineNumber: n,
    });
  }
  return lines;
}

export function buildDiffBlocks(result: DiffResult, modifiedText: string | null): DiffBlock[] {
  const modifiedLines = modifiedText === null ? null : splitLines(modifiedText).lines;
  const blocks: DiffBlock[] = [];
  let nextNew = 1;
  let nextOld = 1;
  result.hunks.forEach((hunk, index) => {
    const startNew = firstLine(hunk.newStart, hunk.newLines);
    if (modifiedLines && startNew > nextNew) {
      blocks.push({
        kind: 'gap',
        id: `gap-${nextNew}`,
        lines: contextLines(modifiedLines, nextNew, startNew - 1, nextOld),
      });
    }
    blocks.push({ kind: 'hunk', hunk, index });
    nextNew = nextLine(hunk.newStart, hunk.newLines);
    nextOld = nextLine(hunk.oldStart, hunk.oldLines);
  });
  if (modifiedLines && result.hunks.length > 0 && nextNew <= modifiedLines.length) {
    blocks.push({
      kind: 'gap',
      id: `gap-${nextNew}`,
      lines: contextLines(modifiedLines, nextNew, modifiedLines.length, nextOld),
    });
  }
  return blocks;
}

/**
 * Pairs removed and added lines for side-by-side display (the same pairing the
 * engine uses for word-level changes). Context lines appear on both sides.
 */
export function splitPairs(lines: readonly DiffLine[]): [DiffLine | null, DiffLine | null][] {
  const pairs: [DiffLine | null, DiffLine | null][] = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line) break;
    if (line.type === 'context') {
      pairs.push([line, line]);
      i++;
      continue;
    }
    const removed: DiffLine[] = [];
    const added: DiffLine[] = [];
    while (lines[i]?.type === 'removed') removed.push(lines[i++] as DiffLine);
    while (lines[i]?.type === 'added') added.push(lines[i++] as DiffLine);
    for (let j = 0; j < Math.max(removed.length, added.length); j++) {
      pairs.push([removed[j] ?? null, added[j] ?? null]);
    }
  }
  return pairs;
}

const DECLARATION =
  /\b(?:function|class|interface|struct|enum|def|func|fn|trait|impl|module)\s+([A-Za-z_$][\w$]*)/;

/**
 * Label for a hunk header, like `git diff`'s function context: the nearest
 * declaration-looking line at or above the first change. Cosmetic only.
 */
export function hunkLabel(hunk: DiffHunk, modifiedLines: readonly string[] | null): string | null {
  const firstChange = hunk.lines.find((line) => line.type !== 'context');
  const from = firstChange?.newLineNumber ?? firstChange?.oldLineNumber ?? hunk.newStart;
  const source = modifiedLines ?? [];
  for (let i = Math.min(from, source.length) - 1; i >= 0; i--) {
    const match = DECLARATION.exec(source[i] ?? '');
    if (match?.[1]) return match[1];
  }
  return null;
}
