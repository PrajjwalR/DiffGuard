import { RefreshCw } from 'lucide-react';
import styles from './RetryNote.module.css';

/**
 * Shown when the server needed a second provider call (ADR-019): the answer
 * is real, but the user should know an automatic retry happened.
 */
export function RetryNote({ providerCalls }: { providerCalls: number | undefined }) {
  if (providerCalls !== 2) return null;
  return (
    <p className={styles.note} role="note">
      <RefreshCw size={13} aria-hidden />
      <span>
        Answered on the second attempt: the server retried once automatically. The reason is listed
        under the details below.
      </span>
    </p>
  );
}
