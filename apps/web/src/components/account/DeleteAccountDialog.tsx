import { LoaderCircle, Trash2, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { authErrorMessage, isCancelled } from '../../auth/errors';
import type { AuthUser } from '../../auth/types';
import { aiKeyStore } from '../../byok/key-store';
import { BRAND } from '../../brand';
import { navigate } from '../../router';
import { Button, IconButton } from '../../ui/Button';
import { Callout } from '../../ui/Callout';
import styles from '../byok/ProviderSettings.module.css';
import own from './DeleteAccountDialog.module.css';

/**
 * Deletes the account after the user proves who they are again (Firebase
 * requires a recent sign-in): their password, or Google for Google accounts.
 */
export function DeleteAccountDialog({ user, onClose }: { user: AuthUser; onClose: () => void }) {
  const { service } = useAuth();
  const usesPassword = user.methods.includes('password');
  const [password, setPassword] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const passwordId = useId();
  const confirmId = useId();

  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.querySelector<HTMLElement>('input, button')?.focus();
    return () => {
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && !busy) {
      onClose();
      return;
    }
    if (event.key !== 'Tab' || !dialog.current) return;
    // Keep focus inside the dialog.
    const focusable = [
      ...dialog.current.querySelectorAll<HTMLElement>('button:not(:disabled), input, a[href]'),
    ];
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!service || !confirmed) return;
    setBusy(true);
    setError(null);
    try {
      await service.reauthenticate(
        usesPassword ? { method: 'password', password } : { method: 'google' },
      );
      await service.deleteAccount();
      aiKeyStore.set(null);
      navigate('/?account=deleted', { replace: true });
    } catch (caught) {
      if (!isCancelled(caught)) setError(authErrorMessage(caught));
      setBusy(false);
    }
  };

  return (
    <div
      className={styles.backdrop}
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        ref={dialog}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => {
          event.stopPropagation();
        }}
        onKeyDown={onKeyDown}
      >
        <div className={styles.head}>
          <Trash2 size={16} aria-hidden />
          <h2 id={titleId} className={styles.title}>
            Delete your account
          </h2>
          <IconButton aria-label="Close" onClick={onClose} disabled={busy}>
            <X size={16} aria-hidden />
          </IconButton>
        </div>
        <form className={styles.body} onSubmit={(event) => void submit(event)}>
          <p className={styles.intro}>
            This permanently deletes the {BRAND.name} account for <strong>{user.email}</strong>{' '}
            (your email and sign-in method). {BRAND.name} stores no code, reviews, or keys, so there
            is nothing else to remove. This cannot be undone.
          </p>
          {error && (
            <Callout tone="danger" role="alert">
              {error}
            </Callout>
          )}
          {usesPassword ? (
            <div className={own.field}>
              <label htmlFor={passwordId}>Confirm with your password</label>
              <input
                id={passwordId}
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                }}
                required
              />
            </div>
          ) : (
            <p className={styles.intro}>You will confirm with Google in a pop-up window.</p>
          )}
          <label className={own.confirm} htmlFor={confirmId}>
            <input
              id={confirmId}
              type="checkbox"
              checked={confirmed}
              onChange={(event) => {
                setConfirmed(event.target.checked);
              }}
            />
            I understand that this deletes my account permanently.
          </label>
          <div className={own.actions}>
            <Button onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="danger"
              disabled={busy || !confirmed || (usesPassword && password === '')}
              icon={busy ? <LoaderCircle size={16} className={own.spin} aria-hidden /> : undefined}
            >
              {usesPassword ? 'Delete account' : 'Confirm with Google and delete'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
