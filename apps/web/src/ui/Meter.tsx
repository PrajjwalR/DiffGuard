import styles from './Meter.module.css';

/** Usage bar against a limit: accent, amber above 85 %, red when over. Decorative; pair it with text. */
export function Meter({ value, max, width = 72 }: { value: number; max: number; width?: number }) {
  const ratio = max > 0 ? Math.min(1, value / max) : 0;
  const level = value > max ? 'over' : ratio > 0.85 ? 'near' : 'ok';
  return (
    <span className={styles.meter} data-level={level} style={{ width }} aria-hidden>
      <span style={{ width: `${value > 0 ? Math.max(ratio * 100, 2) : 0}%` }} />
    </span>
  );
}
