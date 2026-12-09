import { REVIEW_LIMITS } from '@ai-code-reviewer/shared';
import type { AdditionalChange } from '@ai-code-reviewer/shared';

/**
 * Another file of the same commit or pull request, reviewed together with the
 * Step 1 file (Stage 8.3). Loaded from Git or GitHub; not edited by hand.
 */
export type ExtraChange = AdditionalChange;

/** At most this many extra files join the Step 1 file. */
export const MAX_EXTRA_CHANGES = REVIEW_LIMITS.maxChangedFiles - 1;

export function isSameExtras(a: readonly ExtraChange[], b: readonly ExtraChange[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (change, i) =>
        change.fileName === b[i]?.fileName &&
        change.original === b[i]?.original &&
        change.modified === b[i]?.modified,
    )
  );
}

export const extraChars = (extras: readonly ExtraChange[]) =>
  extras.reduce((sum, change) => sum + change.original.length + change.modified.length, 0);
