import { COMPARE_LIMITS, countLines, detectLanguage } from '@ai-code-reviewer/shared';
import {
  ArrowLeftRight,
  FileCode,
  GitCompareArrows,
  GitPullRequest,
  Trash,
  Upload,
  WandSparkles,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { DragEvent, FormEvent, KeyboardEvent } from 'react';
import { readContextFile } from '../context/context-files';
import { Button, IconButton } from '../ui/Button';
import { Meter } from '../ui/Meter';
import type { CompareFormValues } from './compare-form-values';
import styles from './CompareForm.module.css';
import { formatNumber } from '../format';

interface CompareFormProps {
  values: CompareFormValues;
  onChange: (values: CompareFormValues) => void;
  /** Replaces both versions at once (swap, clear): editors also return to the top. */
  onReplace: (values: CompareFormValues) => void;
  onSubmit: () => void;
  isComparing: boolean;
  /** Loads the built-in example (code and related files). */
  onLoadExample: () => void;
  /**
   * Changes whenever both versions are replaced at once (example, swap, clear),
   * so both editors return to the same scroll position.
   */
  scrollResetKey: number;
  /** Reports problems reading a dropped file. */
  onFileError: (message: string) => void;
  /** Opens or closes the GitHub pull request panel (Phase 7). */
  onToggleGitHub: () => void;
  gitHubOpen: boolean;
}

interface VersionStats {
  chars: number;
  lines: number;
  overLimit: boolean;
}

function versionStats(text: string): VersionStats {
  const chars = text.length;
  const lines = countLines(text);
  return {
    chars,
    lines,
    overLimit:
      chars > COMPARE_LIMITS.maxCharsPerVersion || lines > COMPARE_LIMITS.maxLinesPerVersion,
  };
}

function CodeEditor(props: {
  id: string;
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
  onDropFile: (file: File) => void;
  onSubmitShortcut: () => void;
  stats: VersionStats;
  scrollResetKey: number;
}) {
  const { id, label, hint, value, onChange, stats } = props;
  const hintId = `${id}-hint`;
  const gutter = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [dragging, setDragging] = useState(false);
  const lineCount = Math.max(stats.lines, 1);

  // Both editors start at the top whenever their content is replaced together.
  useEffect(() => {
    if (textarea.current) textarea.current.scrollTop = 0;
    if (gutter.current) gutter.current.scrollTop = 0;
  }, [props.scrollResetKey]);

  const onDrop = (event: DragEvent) => {
    const file = event.dataTransfer.files[0];
    if (!file) return;
    event.preventDefault();
    setDragging(false);
    props.onDropFile(file);
  };

  return (
    <div className={styles.version}>
      <label htmlFor={id} className={styles.label}>
        {label} <span className={styles.labelHint}>{hint}</span>
      </label>
      <div
        className={styles.editor}
        data-dragging={dragging}
        data-invalid={stats.overLimit}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={() => {
          setDragging(false);
        }}
        onDrop={onDrop}
      >
        <div className={styles.gutter} ref={gutter} aria-hidden>
          {Array.from(
            { length: Math.min(lineCount, COMPARE_LIMITS.maxLinesPerVersion) },
            (_, i) => (
              <span key={i}>{i + 1}</span>
            ),
          )}
        </div>
        <textarea
          ref={textarea}
          id={id}
          className={styles.code}
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
          }}
          onScroll={(event) => {
            if (gutter.current) gutter.current.scrollTop = event.currentTarget.scrollTop;
          }}
          onKeyDown={(event: KeyboardEvent) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              props.onSubmitShortcut();
            }
          }}
          placeholder="Paste code or drop a file here"
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          aria-describedby={hintId}
          aria-invalid={stats.overLimit}
        />
        {value === '' && (
          <div className={styles.dropHint} aria-hidden>
            <Upload size={18} />
            <span>Drop a file</span>
          </div>
        )}
      </div>
      <p id={hintId} className={stats.overLimit ? styles.hintError : styles.hint}>
        <span>
          {formatNumber(stats.lines)} / {formatNumber(COMPARE_LIMITS.maxLinesPerVersion)} lines ·{' '}
          {formatNumber(stats.chars)} / {formatNumber(COMPARE_LIMITS.maxCharsPerVersion)} characters
          {stats.overLimit && ' (over the limit)'}
        </span>
        <Meter value={stats.chars} max={COMPARE_LIMITS.maxCharsPerVersion} />
      </p>
    </div>
  );
}

/** Step 1: the two versions of the changed file, its name, and an optional language override. */
export function CompareForm({
  values,
  onChange,
  onReplace,
  onSubmit,
  isComparing,
  onLoadExample,
  scrollResetKey,
  onFileError,
  onToggleGitHub,
  gitHubOpen,
}: CompareFormProps) {
  const originalStats = versionStats(values.original);
  const modifiedStats = versionStats(values.modified);
  const overLimit = originalStats.overLimit || modifiedStats.overLimit;
  const isEmpty = values.original === '' && values.modified === '';
  const canSubmit = !overLimit && !isEmpty && !isComparing;
  const detected = values.fileName.trim() ? detectLanguage(values.fileName.trim()) : null;

  const update = (patch: Partial<CompareFormValues>) => {
    onChange({ ...values, ...patch });
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (canSubmit) onSubmit();
  };

  const loadDroppedFile = async (file: File, side: 'original' | 'modified') => {
    const result = await readContextFile(file);
    if (!result.ok) {
      onFileError(`${result.rejected.name}: ${result.rejected.reason}`);
      return;
    }
    onChange({
      ...values,
      [side]: result.content,
      fileName: values.fileName.trim() ? values.fileName : result.path,
    });
  };

  return (
    <form className={styles.form} onSubmit={handleSubmit} aria-label="Compare code versions">
      <header className={styles.head}>
        <div>
          <p className={styles.eyebrow}>Step 1</p>
          <h2 className={styles.title}>Code change</h2>
        </div>
        <div className={styles.toolbar}>
          <Button
            variant="ghost"
            size="sm"
            icon={<GitPullRequest size={14} aria-hidden />}
            aria-expanded={gitHubOpen}
            onClick={onToggleGitHub}
          >
            GitHub PR
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon={<WandSparkles size={14} aria-hidden />}
            onClick={onLoadExample}
          >
            Try an example
          </Button>
          <IconButton
            aria-label="Swap versions"
            title="Swap A and B"
            disabled={isEmpty}
            onClick={() => {
              onReplace({ ...values, original: values.modified, modified: values.original });
            }}
          >
            <ArrowLeftRight size={15} aria-hidden />
          </IconButton>
          <IconButton
            aria-label="Clear both versions"
            title="Clear"
            disabled={isEmpty}
            onClick={() => {
              onReplace({ ...values, original: '', modified: '' });
            }}
          >
            <Trash size={15} aria-hidden />
          </IconButton>
        </div>
      </header>

      <div className={styles.meta}>
        <label className={styles.fileName}>
          <FileCode size={15} aria-hidden />
          <span className="visually-hidden">File name (optional)</span>
          <input
            value={values.fileName}
            onChange={(event) => {
              update({ fileName: event.target.value });
            }}
            placeholder="File name, e.g. src/utils/parse.ts"
            maxLength={COMPARE_LIMITS.maxFileNameLength}
            autoComplete="off"
          />
        </label>
        <label className={styles.language}>
          <span className="visually-hidden">Language (optional)</span>
          <input
            value={values.language}
            onChange={(event) => {
              update({ language: event.target.value });
            }}
            placeholder={detected ? `${detected} · detected` : 'Language · auto'}
            maxLength={COMPARE_LIMITS.maxLanguageLength}
            autoComplete="off"
          />
        </label>
      </div>

      <div className={styles.versions}>
        <CodeEditor
          id="original-code"
          label="Original"
          hint="(version A)"
          value={values.original}
          onChange={(original) => {
            update({ original });
          }}
          onDropFile={(file) => {
            void loadDroppedFile(file, 'original');
          }}
          onSubmitShortcut={() => {
            if (canSubmit) onSubmit();
          }}
          stats={originalStats}
          scrollResetKey={scrollResetKey}
        />
        <CodeEditor
          id="modified-code"
          label="Modified"
          hint="(version B)"
          value={values.modified}
          onChange={(modified) => {
            update({ modified });
          }}
          onDropFile={(file) => {
            void loadDroppedFile(file, 'modified');
          }}
          onSubmitShortcut={() => {
            if (canSubmit) onSubmit();
          }}
          stats={modifiedStats}
          scrollResetKey={scrollResetKey}
        />
      </div>

      <footer className={styles.actions}>
        <Button
          type="submit"
          variant="primary"
          icon={<GitCompareArrows size={16} aria-hidden />}
          disabled={!canSubmit}
        >
          {isComparing ? 'Comparing…' : 'Compare'}
        </Button>
        {overLimit ? (
          <span className={styles.hintError}>
            Reduce the input to within the limits to compare.
          </span>
        ) : (
          <span className={styles.hint}>
            <kbd>⌘</kbd> <kbd>↵</kbd> to compare · nothing is sent to an AI at this step
          </span>
        )}
      </footer>
    </form>
  );
}
