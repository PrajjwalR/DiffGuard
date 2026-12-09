import { Check } from 'lucide-react';
import { prefersReducedMotion } from '../hooks/useMediaQuery';
import styles from './StepNav.module.css';

export type StepState = 'done' | 'current' | 'optional' | 'blocked';

export interface Step {
  /** Id of the section the step scrolls to. */
  target: string;
  label: string;
  detail: string;
  state: StepState;
}

const STATE_LABEL: Readonly<Record<StepState, string>> = {
  done: 'done',
  current: 'current step',
  optional: 'optional',
  blocked: 'not available yet',
};

/** The Code → Related files → Review workflow. Each step scrolls to its section. */
export function StepNav({ steps }: { steps: readonly Step[] }) {
  return (
    <nav className={styles.steps} aria-label="Workflow">
      <ol>
        {steps.map((step, index) => (
          <li key={step.target}>
            <a
              href={`#${step.target}`}
              className={styles.step}
              data-state={step.state}
              aria-current={step.state === 'current' ? 'step' : undefined}
              onClick={(event) => {
                event.preventDefault();
                document.getElementById(step.target)?.scrollIntoView({
                  behavior: prefersReducedMotion() ? 'auto' : 'smooth',
                  block: 'start',
                });
              }}
            >
              <span className={styles.num} aria-hidden>
                {step.state === 'done' ? <Check size={13} /> : index + 1}
              </span>
              <span className={styles.text}>
                <span className={styles.label}>
                  {step.label}
                  <span className="visually-hidden">, {STATE_LABEL[step.state]}</span>
                </span>
                <span className={styles.detail}>{step.detail}</span>
              </span>
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}
