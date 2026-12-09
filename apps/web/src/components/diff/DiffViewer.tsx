import { splitLines } from '@ai-code-reviewer/shared';
import type { DiffLine, DiffResult, LineEnding, Severity } from '@ai-code-reviewer/shared';
import { ChevronsUpDown, Columns2, Rows2, TextWrap } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useHighlightedLines } from '../../highlight/useHighlightedLines';
import type { Token } from '../../highlight/highlighter';
import { prefersReducedMotion } from '../../hooks/useMediaQuery';
import { Badge } from '../../ui/Badge';
import { CodeText } from '../../ui/CodeText';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { buildDiffBlocks, hunkLabel, splitPairs } from './diff-model';
import styles from './DiffViewer.module.css';

/** A finding anchored to a line of the changed file, shown as a dot in the gutter. */
export interface DiffMarker {
  findingId: string;
  title: string;
  severity: Severity;
  side: 'original' | 'modified';
  line: number;
}

/** Lines to scroll to and highlight; `nonce` replays the highlight for the same lines. */
export interface DiffTarget {
  side: 'original' | 'modified';
  start: number;
  end: number;
  nonce: number;
}

export type DiffLayout = 'unified' | 'split';

interface DiffViewerProps {
  result: DiffResult;
  /** The compared texts, used to expand unchanged lines and for syntax colours. */
  originalText: string | null;
  modifiedText: string | null;
  isStale: boolean;
  /** Narrow screens have no room for two columns. */
  forceUnified: boolean;
  markers: readonly DiffMarker[];
  activeFindingId: string | null;
  target: DiffTarget | null;
  onSelectFinding: (findingId: string) => void;
}

const LINE_ENDING_LABEL: Readonly<Record<LineEnding, string>> = {
  lf: 'LF',
  crlf: 'CRLF',
  cr: 'CR',
  mixed: 'mixed',
  none: 'none',
};

const SEVERITY_ORDER: readonly Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

/** Notes about differences the line diff intentionally does not show. */
function diffNotes(result: DiffResult): string[] {
  const notes: string[] = [];
  if (!result.minimal) {
    notes.push(
      'This change is too large for a minimal line diff. The changed region is shown as a single block replacement.',
    );
  }
  const { original, modified } = result;
  if (
    original.lineEnding !== modified.lineEnding &&
    original.lineEnding !== 'none' &&
    modified.lineEnding !== 'none'
  ) {
    notes.push(
      `Line endings differ (${LINE_ENDING_LABEL[original.lineEnding]} → ${LINE_ENDING_LABEL[modified.lineEnding]}). They are normalized and not shown as changes.`,
    );
  }
  if (original.lineCount > 0 && modified.lineCount > 0) {
    if (original.endsWithNewline && !modified.endsWithNewline) {
      notes.push('The final newline at the end of the file was removed.');
    } else if (!original.endsWithNewline && modified.endsWithNewline) {
      notes.push('A final newline was added at the end of the file.');
    }
  }
  return notes;
}

const lineKey = (line: DiffLine) =>
  line.newLineNumber !== null ? `new-${line.newLineNumber}` : `old-${line.oldLineNumber ?? 0}`;

function inTarget(target: DiffTarget | null, line: DiffLine): boolean {
  if (!target) return false;
  const number = target.side === 'modified' ? line.newLineNumber : line.oldLineNumber;
  return number !== null && number >= target.start && number <= target.end;
}

export function DiffViewer({
  result,
  originalText,
  modifiedText,
  isStale,
  forceUnified,
  markers,
  activeFindingId,
  target,
  onSelectFinding,
}: DiffViewerProps) {
  const [layout, setLayout] = useState<DiffLayout>('unified');
  const [wrap, setWrap] = useState(false);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const body = useRef<HTMLDivElement>(null);
  const effectiveLayout: DiffLayout = forceUnified ? 'unified' : layout;
  const notes = diffNotes(result);

  const blocks = useMemo(() => buildDiffBlocks(result, modifiedText), [result, modifiedText]);
  const modifiedLines = useMemo(
    () => (modifiedText === null ? null : splitLines(modifiedText).lines),
    [modifiedText],
  );
  const originalTokens = useHighlightedLines(originalText ?? '', result.language, result.fileName);
  const modifiedTokens = useHighlightedLines(modifiedText ?? '', result.language, result.fileName);

  const markersByLine = useMemo(() => {
    const map = new Map<string, DiffMarker[]>();
    for (const marker of markers) {
      const key = `${marker.side === 'modified' ? 'new' : 'old'}-${marker.line}`;
      map.set(key, [...(map.get(key) ?? []), marker]);
    }
    return map;
  }, [markers]);

  // A jump into a collapsed stretch opens it (derived, so no extra render), then scrolls.
  const targetGap = useMemo(() => {
    if (!target) return null;
    const gap = blocks.find(
      (block) => block.kind === 'gap' && block.lines.some((line) => inTarget(target, line)),
    );
    return gap?.kind === 'gap' ? gap.id : null;
  }, [blocks, target]);
  const isOpen = (id: string) => opened.has(id) || id === targetGap;

  useEffect(() => {
    if (!target) return;
    const prefix = target.side === 'modified' ? 'new' : 'old';
    requestAnimationFrame(() => {
      const key = `${prefix}-${target.start}`;
      body.current
        ?.querySelector(`[data-line="${key}"], [data-line-alt="${key}"]`)
        ?.scrollIntoView({
          block: 'center',
          inline: 'nearest',
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        });
    });
  }, [target]);

  const tokensFor = (line: DiffLine, side: 'old' | 'new'): readonly Token[] | undefined => {
    if (side === 'old') {
      return line.oldLineNumber === null ? undefined : originalTokens?.[line.oldLineNumber - 1];
    }
    return line.newLineNumber === null ? undefined : modifiedTokens?.[line.newLineNumber - 1];
  };

  const marker = (line: DiffLine | null) => {
    const found = line ? markersByLine.get(lineKey(line)) : undefined;
    const top = found
      ? [...found].sort(
          (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity),
        )[0]
      : undefined;
    return (
      <span className={styles.marker}>
        {top && found && (
          <button
            type="button"
            className={styles.dot}
            data-severity={top.severity}
            data-active={found.some((m) => m.findingId === activeFindingId)}
            aria-label={`Show finding ${found.map((m) => m.findingId).join(', ')}`}
            title={found.map((m) => `${m.findingId}: ${m.title}`).join('\n')}
            onClick={() => {
              onSelectFinding(top.findingId);
            }}
          />
        )}
      </span>
    );
  };

  const unifiedRow = (line: DiffLine) => {
    const side = line.type === 'removed' ? 'old' : 'new';
    return (
      <div
        key={`${line.type}-${line.oldLineNumber ?? ''}-${line.newLineNumber ?? ''}`}
        className={`${styles.row} ${styles[line.type]}`}
        data-line-type={line.type}
        data-line={lineKey(line)}
        data-highlight={inTarget(target, line) ? String(target?.nonce ?? 0) : undefined}
      >
        <span className={styles.gutter}>
          {marker(line)}
          <span className={styles.num}>{line.oldLineNumber ?? ''}</span>
          <span className={styles.num}>{line.newLineNumber ?? ''}</span>
          <span
            className={styles.sign}
            aria-label={line.type === 'context' ? undefined : line.type}
          >
            {line.type === 'added' ? '+' : line.type === 'removed' ? '−' : ''}
          </span>
        </span>
        <code className={styles.code}>
          <CodeText
            text={line.content}
            tokens={tokensFor(line, side)}
            changes={line.type === 'context' ? undefined : line.changes}
            changeKind={line.type === 'removed' ? 'removed' : 'added'}
          />
        </code>
      </div>
    );
  };

  const splitCell = (line: DiffLine | null, side: 'old' | 'new') => {
    if (!line) return <span className={styles.splitEmpty} />;
    return (
      <span
        className={`${styles.splitCell} ${styles[line.type]}`}
        data-highlight={inTarget(target, line) ? String(target?.nonce ?? 0) : undefined}
      >
        <span className={styles.num}>
          {(side === 'old' ? line.oldLineNumber : line.newLineNumber) ?? ''}
        </span>
        <code className={styles.code}>
          <CodeText
            text={line.content}
            tokens={tokensFor(line, side)}
            changes={line.type === 'context' ? undefined : line.changes}
            changeKind={line.type === 'removed' ? 'removed' : 'added'}
          />
        </code>
      </span>
    );
  };

  const splitRows = (lines: readonly DiffLine[]) =>
    splitPairs(lines).map(([left, right]) => {
      const anchor = right ?? left;
      return (
        <div
          key={`${left ? lineKey(left) : ''}|${right ? lineKey(right) : ''}`}
          className={styles.splitRow}
          data-line={anchor ? lineKey(right ?? anchor) : undefined}
          data-line-type={right?.type === 'added' ? 'added' : (left?.type ?? 'context')}
          data-line-alt={left && right && left !== right ? lineKey(left) : undefined}
        >
          {marker(right ?? left)}
          {splitCell(left, 'old')}
          {splitCell(right, 'new')}
        </div>
      );
    });

  const rows = (lines: readonly DiffLine[]) =>
    effectiveLayout === 'unified' ? lines.map(unifiedRow) : splitRows(lines);

  return (
    <section className={styles.view} aria-labelledby="diff-heading">
      <header className={styles.header}>
        <div className={styles.title}>
          <h2 id="diff-heading" className={styles.fileName}>
            {result.fileName ?? 'Untitled file'}
          </h2>
          {result.language && <Badge>{result.language}</Badge>}
          <span className={styles.additions}>+{result.stats.additions}</span>
          <span className={styles.deletions}>−{result.stats.deletions}</span>
          <span className={styles.meta}>
            {result.modified.lineCount.toLocaleString('en-US')} lines
          </span>
        </div>
        {result.hasChanges && (
          <div className={styles.controls}>
            {effectiveLayout === 'unified' && (
              <button
                type="button"
                className={styles.toggle}
                aria-pressed={wrap}
                title="Wrap long lines"
                onClick={() => {
                  setWrap((value) => !value);
                }}
              >
                <TextWrap size={14} aria-hidden /> Wrap
              </button>
            )}
            {!forceUnified && (
              <SegmentedControl
                label="Diff layout"
                value={layout}
                onChange={setLayout}
                options={[
                  {
                    value: 'unified',
                    label: (
                      <>
                        <Rows2 size={14} aria-hidden /> Unified
                      </>
                    ),
                  },
                  {
                    value: 'split',
                    label: (
                      <>
                        <Columns2 size={14} aria-hidden /> Split
                      </>
                    ),
                  },
                ]}
              />
            )}
          </div>
        )}
      </header>

      {isStale && (
        <p className={styles.stale} role="status">
          The inputs have changed since this comparison. Compare again to update it.
        </p>
      )}

      {notes.length > 0 && (
        <ul className={styles.notes}>
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}

      {result.hasChanges ? (
        <div
          className={styles.diff}
          ref={body}
          data-layout={effectiveLayout}
          data-wrap={effectiveLayout === 'split' || wrap}
        >
          {blocks.map((block) => {
            if (block.kind === 'gap') {
              if (isOpen(block.id)) {
                return (
                  <div key={block.id} className={styles.block}>
                    {rows(block.lines)}
                  </div>
                );
              }
              const first = block.lines[0]?.newLineNumber ?? 0;
              const last = block.lines[block.lines.length - 1]?.newLineNumber ?? 0;
              const count = block.lines.length;
              return (
                <button
                  key={block.id}
                  type="button"
                  className={styles.expand}
                  onClick={() => {
                    setOpened((current) => new Set(current).add(block.id));
                  }}
                >
                  <ChevronsUpDown size={14} aria-hidden />
                  Show {count.toLocaleString('en-US')} unchanged {count === 1 ? 'line' : 'lines'}
                  <span className={styles.range}>
                    {first}–{last}
                  </span>
                </button>
              );
            }
            const { hunk } = block;
            const label = hunkLabel(hunk, modifiedLines);
            return (
              <div key={`hunk-${block.index}`} className={styles.block}>
                <div className={styles.hunk}>
                  <span>
                    @@ −{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@
                  </span>
                  {label && <span className={styles.hunkLabel}>{label}</span>}
                </div>
                {rows(hunk.lines)}
              </div>
            );
          })}
        </div>
      ) : (
        <p className={styles.empty}>No line differences between the two versions.</p>
      )}
    </section>
  );
}
