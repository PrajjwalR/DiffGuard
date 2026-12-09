import type { LineEnding } from './compare.js';

export interface SplitText {
  lines: string[];
  lineEnding: LineEnding;
  endsWithNewline: boolean;
}

function detectLineEnding(text: string): LineEnding {
  const crlf = text.match(/\r\n/g)?.length ?? 0;
  const cr = text.match(/\r(?!\n)/g)?.length ?? 0;
  const lf = text.match(/(?<!\r)\n/g)?.length ?? 0;
  const kinds = [crlf > 0, cr > 0, lf > 0].filter(Boolean).length;
  if (kinds === 0) return 'none';
  if (kinds > 1) return 'mixed';
  if (crlf > 0) return 'crlf';
  return cr > 0 ? 'cr' : 'lf';
}

/**
 * Splits text into lines, normalizing CRLF/CR to LF so that line-ending
 * differences alone never show up as changed lines. A final trailing newline
 * terminates the last line rather than starting an empty one.
 */
export function splitLines(text: string): SplitText {
  const lineEnding = detectLineEnding(text);
  if (text === '') return { lines: [], lineEnding, endsWithNewline: false };

  const lines = text.split(/\r\n|\r|\n/);
  const endsWithNewline = lines[lines.length - 1] === '';
  if (endsWithNewline) lines.pop();
  return { lines, lineEnding, endsWithNewline };
}
