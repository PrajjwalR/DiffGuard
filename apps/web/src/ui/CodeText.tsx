import type { LineChange } from '@ai-code-reviewer/shared';
import type { CSSProperties } from 'react';
import type { Token } from '../highlight/highlighter';

interface CodeTextProps {
  text: string;
  /** Syntax tokens for this line; plain text when absent. */
  tokens?: readonly Token[] | null | undefined;
  /** Changed character ranges within the line (word-level diff). */
  changes?: readonly LineChange[] | undefined;
  changeKind?: 'added' | 'removed';
}

interface Piece {
  content: string;
  token: Token | null;
  changed: boolean;
}

/** Splits syntax tokens at change boundaries, so colours and change marks combine. */
function pieces(
  text: string,
  tokens: readonly Token[] | null | undefined,
  changes: readonly LineChange[],
): Piece[] {
  // Tokens must cover the text exactly; otherwise fall back to plain text.
  const usable = tokens && tokens.map((t) => t.content).join('') === text ? tokens : null;
  const source = usable
    ? usable.map((token) => ({ content: token.content, token }))
    : [{ content: text, token: null }];
  const isChanged = (from: number, to: number) =>
    changes.some((range) => from >= range.start && to <= range.end);
  const out: Piece[] = [];
  let offset = 0;
  for (const { content, token } of source) {
    const start = offset;
    const end = offset + content.length;
    const cuts = new Set([start, end]);
    for (const range of changes) {
      if (range.start > start && range.start < end) cuts.add(range.start);
      if (range.end > start && range.end < end) cuts.add(range.end);
    }
    const sorted = [...cuts].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length - 1; i++) {
      const from = sorted[i] ?? start;
      const to = sorted[i + 1] ?? end;
      if (to > from) {
        out.push({
          content: content.slice(from - start, to - start),
          token,
          changed: isChanged(from, to),
        });
      }
    }
    offset = end;
  }
  return out;
}

/** One line of code with optional syntax colours and word-level change marks. */
export function CodeText({ text, tokens, changes = [], changeKind = 'added' }: CodeTextProps) {
  if (text === '') return <span>{'​'}</span>;
  if (!tokens && changes.length === 0) return <>{text}</>;
  return (
    <>
      {pieces(text, tokens, changes).map((piece, i) => {
        const style = piece.token
          ? ({ '--tk-dark': piece.token.dark, '--tk-light': piece.token.light } as CSSProperties)
          : undefined;
        const className = [piece.token ? 'tk' : '', piece.changed ? `word-${changeKind}` : '']
          .filter(Boolean)
          .join(' ');
        return (
          <span key={i} className={className || undefined} style={style}>
            {piece.content}
          </span>
        );
      })}
    </>
  );
}
