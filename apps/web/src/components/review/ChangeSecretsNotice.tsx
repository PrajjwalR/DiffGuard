import { SECRET_SCAN_DISCLAIMER } from '@ai-code-reviewer/shared';
import { KeyRound } from 'lucide-react';
import type { ChangeSecrets } from '../../changes/change-secrets';
import { Callout } from '../../ui/Callout';
import styles from './ChangeSecretsNotice.module.css';

/**
 * Secret findings in the changed code (ADR-054): credentials block the review;
 * possible secrets need an explicit confirmation before anything is sent.
 */
export function ChangeSecretsNotice({
  secrets,
  confirmed,
  onConfirm,
}: {
  secrets: ChangeSecrets;
  confirmed: boolean;
  onConfirm: (confirmed: boolean) => void;
}) {
  if (secrets.messages.length === 0) return null;
  return (
    <Callout
      tone={secrets.blocked ? 'danger' : 'warning'}
      title={
        secrets.blocked
          ? 'The changed code contains a credential'
          : 'The changed code may contain a secret'
      }
    >
      <ul className={styles.list}>
        {secrets.messages.map((message) => (
          <li key={message}>
            <KeyRound size={13} aria-hidden />
            <span>{message}</span>
          </li>
        ))}
      </ul>
      {secrets.needsConfirmation && (
        <label className={styles.confirm}>
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => {
              onConfirm(event.target.checked);
            }}
          />
          I checked these lines: they are not real secrets. Send the change to the AI provider.
        </label>
      )}
      <p className={styles.note}>{SECRET_SCAN_DISCLAIMER}</p>
    </Callout>
  );
}
