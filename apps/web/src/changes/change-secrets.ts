import { describeChangeSecretFinding, detectChangeSecrets } from '@ai-code-reviewer/shared';
import type { AdditionalChange, ReviewRequest } from '@ai-code-reviewer/shared';

/**
 * Secret check of the changed code before it is sent (Stage 8.10, ADR-054).
 * The API enforces the same rules; this gives feedback before the click.
 */
export interface ChangeSecrets {
  /** One user-facing line per finding; never contains the matched text. */
  messages: string[];
  /** A recognizable credential: the review cannot be sent. */
  blocked: boolean;
  /** Only "possible" findings: the user may confirm they are not real secrets. */
  needsConfirmation: boolean;
}

type ChangedCode = Pick<AdditionalChange, 'original' | 'modified'> & {
  fileName?: string | undefined;
};

const changesOf = (request: ReviewRequest): ChangedCode[] => [
  request,
  ...(request.additionalChanges ?? []),
];

export function scanChangeSecrets(request: ReviewRequest): ChangeSecrets {
  const findings = changesOf(request).flatMap((change) =>
    detectChangeSecrets(change.original, change.modified).map((finding) =>
      describeChangeSecretFinding(finding, change.fileName || undefined),
    ),
  );
  const blocked = findings.some((message) => message.startsWith('Blocked:'));
  return { messages: findings, blocked, needsConfirmation: !blocked && findings.length > 0 };
}

const hasPossible = (change: ChangedCode) =>
  detectChangeSecrets(change.original, change.modified).some(
    (finding) => finding.confidence === 'possible',
  );

/** Marks each changed file with "possible" findings as confirmed by the user. */
export function acknowledgeChangeSecrets(request: ReviewRequest): ReviewRequest {
  return {
    ...request,
    ...(hasPossible(request) ? { acknowledgeSecretWarning: true } : {}),
    ...(request.additionalChanges
      ? {
          additionalChanges: request.additionalChanges.map((change) =>
            hasPossible(change) ? { ...change, acknowledgeSecretWarning: true } : change,
          ),
        }
      : {}),
  };
}
