import { CircleCheck, Info, Lightbulb, TriangleExclamationPoint } from 'lucide-react';
import type { ReactNode } from 'react';
import styles from './Callout.module.css';

type Tone = 'info' | 'warning' | 'danger' | 'success' | 'fix';

const ICON = {
  info: Info,
  warning: TriangleExclamationPoint,
  danger: TriangleExclamationPoint,
  success: CircleCheck,
  fix: Lightbulb,
} as const;

/** Highlighted message with an icon and optional title and actions. */
export function Callout({
  tone,
  title,
  children,
  role,
}: {
  tone: Tone;
  title?: ReactNode;
  children?: ReactNode;
  role?: 'alert' | 'status';
}) {
  const Icon = ICON[tone];
  return (
    <div className={`${styles.callout} ${styles[tone]}`} role={role}>
      <Icon size={16} className={styles.icon} aria-hidden />
      <div className={styles.body}>
        {title && <strong className={styles.title}>{title}</strong>}
        {children}
      </div>
    </div>
  );
}
