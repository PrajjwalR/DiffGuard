import { detectLanguage, splitLines } from '@ai-code-reviewer/shared';
import { FileCode, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useHighlightedLines } from '../highlight/useHighlightedLines';
import { Badge } from '../ui/Badge';
import { IconButton } from '../ui/Button';
import { CodeText } from '../ui/CodeText';
import styles from './CodePeek.module.css';

interface CodePeekProps {
  path: string;
  /** `null` when the file is no longer among the related files. */
  content: string | null;
  /** Lines to highlight (1-based, inclusive), if any. */
  start: number | null;
  end: number | null;
  onClose: () => void;
}

/** Read-only preview of a related file, opened from a finding or the file list. Esc closes it. */
export function CodePeek({ path, content, start, end, onClose }: CodePeekProps) {
  const close = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const tokens = useHighlightedLines(content ?? '', detectLanguage(path), path);
  const lines = content === null ? [] : splitLines(content).lines;

  useEffect(() => {
    const previous = document.activeElement;
    close.current?.focus();
    body.current?.querySelector('[data-highlight="true"]')?.scrollIntoView({ block: 'center' });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [onClose]);

  const highlighted = (line: number) => start !== null && line >= start && line <= (end ?? start);

  return (
    <div className={styles.backdrop} onClick={onClose}>
      <aside
        className={styles.sheet}
        role="dialog"
        aria-modal="true"
        aria-label={`Preview of ${path}`}
        onClick={(event) => {
          event.stopPropagation();
        }}
      >
        <header className={styles.head}>
          <FileCode size={16} aria-hidden />
          <span className={styles.path}>{path}</span>
          {start !== null && (
            <Badge tone="accent">
              {start === (end ?? start) ? `line ${start}` : `lines ${start}–${end ?? start}`}
            </Badge>
          )}
          <IconButton ref={close} aria-label="Close preview" onClick={onClose}>
            <X size={16} aria-hidden />
          </IconButton>
        </header>
        <div className={styles.body} ref={body}>
          {content === null ? (
            <p className={styles.missing}>
              This file is no longer among the related files, so it cannot be shown.
            </p>
          ) : (
            lines.map((text, index) => (
              <div key={index} className={styles.row} data-highlight={highlighted(index + 1)}>
                <span className={styles.num}>{index + 1}</span>
                <code className={styles.code}>
                  <CodeText text={text} tokens={tokens?.[index]} />
                </code>
              </div>
            ))
          )}
        </div>
      </aside>
    </div>
  );
}
