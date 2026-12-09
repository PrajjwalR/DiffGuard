import type { DiffResult } from '@ai-code-reviewer/shared';
import styles from './DiffFileTabs.module.css';

export interface DiffFile {
  /** null: the Step 1 file. */
  key: string | null;
  label: string;
  result: DiffResult;
  /** Findings that point into this file. */
  findings: number;
}

/** Stage 8.3: switches the diff pane between the changed files of a multi-file review. */
export function DiffFileTabs({
  files,
  active,
  onSelect,
}: {
  files: readonly DiffFile[];
  active: string | null;
  onSelect: (key: string | null) => void;
}) {
  return (
    <div className={styles.tabs} role="tablist" aria-label="Changed files">
      {files.map((file) => (
        <button
          key={file.key ?? ''}
          type="button"
          role="tab"
          aria-selected={file.key === active}
          className={styles.tab}
          onClick={() => {
            onSelect(file.key);
          }}
        >
          <span className={styles.name}>{file.label}</span>
          <span className={styles.stats}>
            +{file.result.stats.additions} −{file.result.stats.deletions}
          </span>
          {file.findings > 0 && <span className={styles.count}>{file.findings}</span>}
        </button>
      ))}
    </div>
  );
}
