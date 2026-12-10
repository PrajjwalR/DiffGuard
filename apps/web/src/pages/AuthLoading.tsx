import { LoaderCircle } from 'lucide-react';
import styles from './AuthPages.module.css';

/** A full-page wait while the session is restored or a page loads. */
export function AuthLoading({ label = 'Checking your session…' }: { label?: string }) {
  return (
    <main className={styles.loading}>
      <div role="status">
        <LoaderCircle size={20} className={styles.spin} aria-hidden />
        <span>{label}</span>
      </div>
    </main>
  );
}
