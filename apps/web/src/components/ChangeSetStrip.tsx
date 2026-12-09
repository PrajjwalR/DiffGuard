import { Files, X } from 'lucide-react';
import type { ExtraChange } from '../changes/change-set';
import { MAX_EXTRA_CHANGES } from '../changes/change-set';
import { IconButton, Button } from '../ui/Button';
import styles from './ChangeSetStrip.module.css';

interface ChangeSetStripProps {
  /** The Step 1 file's name. */
  primary: string;
  extras: readonly ExtraChange[];
  onRemove: (fileName: string) => void;
  onClear: () => void;
}

/**
 * Stage 8.3: the other files of a commit or pull request that are reviewed
 * together with the Step 1 file, in one AI request.
 */
export function ChangeSetStrip({ primary, extras, onRemove, onClear }: ChangeSetStripProps) {
  if (extras.length === 0) return null;
  return (
    <section className={styles.strip} aria-label="Changed files reviewed together">
      <div className={styles.head}>
        <p className={styles.title}>
          <Files size={14} aria-hidden /> Reviewed together: {extras.length + 1} changed files
          <span className={styles.muted}> (up to {MAX_EXTRA_CHANGES + 1})</span>
        </p>
        <Button size="sm" variant="ghost" onClick={onClear}>
          Review only {primary || 'the Step 1 file'}
        </Button>
      </div>
      <ul className={styles.list}>
        <li className={styles.chip} data-primary="true">
          <span className={styles.path}>{primary || 'Step 1 file'}</span>
          <span className={styles.muted}>Step 1</span>
        </li>
        {extras.map((change) => (
          <li key={change.fileName} className={styles.chip}>
            <span className={styles.path}>{change.fileName}</span>
            <IconButton
              aria-label={`Remove ${change.fileName} from this review`}
              title="Remove"
              onClick={() => {
                onRemove(change.fileName);
              }}
            >
              <X size={13} aria-hidden />
            </IconButton>
          </li>
        ))}
      </ul>
      <p className={styles.muted}>
        Step 1 edits the first file; the others come from Git or GitHub as loaded. Compare shows
        each file; one AI review covers them all.
      </p>
    </section>
  );
}
