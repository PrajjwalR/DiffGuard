/**
 * Maps character offsets to 1-based line numbers using the same line breaks as
 * `splitLines` (CRLF, CR, LF). Parsers may count other characters (U+2028) as
 * line breaks; using this index keeps every line number consistent with the
 * numbered listings shown to the model and with finding validation.
 */
export function createLineIndex(text: string): (offset: number) => number {
  const starts = [0];
  for (const match of text.matchAll(/\r\n|\r|\n/g)) starts.push(match.index + match[0].length);

  return (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((starts[mid] ?? 0) <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
}
