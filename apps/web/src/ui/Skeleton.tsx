import styles from './Skeleton.module.css';

/** Placeholder card shown while results load. Purely decorative. */
export function SkeletonCard({ delay = 0 }: { delay?: number }) {
  return (
    <div className={styles.card} style={{ animationDelay: `${delay}ms` }} aria-hidden>
      <span className={styles.row}>
        <span className={`${styles.bar} ${styles.pill}`} />
        <span className={styles.bar} />
      </span>
      <span className={`${styles.bar} ${styles.short}`} />
    </div>
  );
}
