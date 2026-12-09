import { countLines } from '@ai-code-reviewer/shared';
import { useEffect, useState } from 'react';
import { grammarFor, highlight, MAX_HIGHLIGHT_LINES } from './highlighter';
import type { Token } from './highlighter';

/**
 * Syntax tokens per line, or `null` while loading, for unknown languages, for
 * very large inputs, or if highlighting fails. Callers always render plain
 * text when this is `null`, so highlighting is purely cosmetic.
 */
export function useHighlightedLines(
  code: string,
  language: string | null,
  fileName: string | null,
): Token[][] | null {
  const grammar = grammarFor(language, fileName);
  const [result, setResult] = useState<{ key: string; tokens: Token[][] } | null>(null);
  const key = `${grammar ?? ''}\u0000${code}`;
  const enabled = grammar !== null && code !== '' && countLines(code) <= MAX_HIGHLIGHT_LINES;

  useEffect(() => {
    if (!enabled || !grammar) return;
    let active = true;
    highlight(code, grammar).then(
      (tokens) => {
        if (active) setResult({ key, tokens });
      },
      () => {
        // Cosmetic only: on failure the code stays plain.
      },
    );
    return () => {
      active = false;
    };
  }, [enabled, grammar, code, key]);

  return enabled && result?.key === key ? result.tokens : null;
}
