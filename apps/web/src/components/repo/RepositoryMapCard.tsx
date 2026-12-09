import {
  CONTEXT_LIMITS,
  estimateTokens,
  renderRepositoryMap,
  repositoryMapChars,
} from '@ai-code-reviewer/shared';
import type { RepositoryMap } from '@ai-code-reviewer/shared';
import { Network } from 'lucide-react';
import { useId } from 'react';
import { formatNumber } from '../../format';
import styles from './RepositoryMapCard.module.css';

const plural = (count: number, singular: string, pluralForm: string) =>
  `${formatNumber(count)} ${count === 1 ? singular : pluralForm}`;

interface RepositoryMapCardProps {
  /** The map that would be sent; null when it is off or nothing fits. */
  map: RepositoryMap | null;
  include: boolean;
  onIncludeChange: (include: boolean) => void;
  /** Characters of related files already in the review (they share the budget). */
  contextChars: number;
}

/**
 * The repository map sent with a review: paths of related files and how they
 * import each other, never contents. The user sees exactly what is sent and
 * can turn it off.
 */
export function RepositoryMapCard({
  map,
  include,
  onIncludeChange,
  contextChars,
}: RepositoryMapCardProps) {
  const switchId = useId();
  const chars = map ? repositoryMapChars(map) : 0;
  const noRoom = include && !map && contextChars >= CONTEXT_LIMITS.maxTotalChars - 100;
  return (
    <section className={styles.card} aria-labelledby={`${switchId}-title`}>
      <div className={styles.head}>
        <h3 id={`${switchId}-title`} className={styles.heading}>
          <Network size={15} aria-hidden /> Repository map
        </h3>
        <label className={styles.toggle} htmlFor={switchId}>
          <input
            id={switchId}
            type="checkbox"
            checked={include}
            onChange={(event) => {
              onIncludeChange(event.target.checked);
            }}
          />
          Send with the review
        </label>
      </div>
      {!include ? (
        <p className={styles.text}>
          Off. The AI sees only the changed file and the related files you add, and cannot ask for
          other files.
        </p>
      ) : map ? (
        <>
          <p className={styles.text}>
            Lists {plural(map.entries.length, 'related file', 'related files')} by path, with how
            each relates to the changed file, so the AI knows what it was not shown and can ask for
            it. No file contents.
          </p>
          <p className={styles.muted}>
            {formatNumber(chars)} characters (≈ {formatNumber(estimateTokens(chars))} tokens),
            counted in the {formatNumber(CONTEXT_LIMITS.maxTotalChars)}-character limit; it gets
            shorter as you add files.
            {map.omittedEntries > 0 &&
              ` ${plural(map.omittedEntries, 'less related file is', 'less related files are')} left out to stay within the limits.`}
          </p>
          <details className={styles.details}>
            <summary>Show exactly what is sent</summary>
            <pre className={styles.preview} tabIndex={0} aria-label="Repository map text">
              {renderRepositoryMap(map)}
            </pre>
          </details>
        </>
      ) : (
        <p className={styles.text}>
          {noRoom
            ? 'Not sent: the related files already use the whole character limit.'
            : 'Not sent: no related files were found for the changed file.'}
        </p>
      )}
    </section>
  );
}
