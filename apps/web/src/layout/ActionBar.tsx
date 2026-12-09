import type { ReactNode } from 'react';
import styles from './ActionBar.module.css';

/**
 * Tablet and mobile only (rendered by App below the desktop breakpoint): the
 * next action stays one tap away wherever the user has scrolled.
 */
export function ActionBar({ summary, action }: { summary: string; action: ReactNode }) {
  return (
    <div className={styles.bar} role="region" aria-label="Next step">
      <span className={styles.text}>{summary}</span>
      {action}
    </div>
  );
}
