import { ChevronDown, LogOut, Shield, Trash2, UserRound } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import type { AuthUser } from '../../auth/types';
import { aiKeyStore } from '../../byok/key-store';
import { BRAND } from '../../brand';
import { navigate } from '../../router';
import { DeleteAccountDialog } from './DeleteAccountDialog';
import styles from './AccountMenu.module.css';

/** The signed-in user's menu in the top bar: who is signed in, log out, delete account. */
export function AccountMenu({ user }: { user: AuthUser }) {
  const { service } = useAuth();
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const logOut = () => {
    // The AI key is per person: it never outlives the session that added it.
    aiKeyStore.set(null);
    navigate('/', { replace: true });
    void service?.signOut();
  };

  return (
    <div className={styles.root} ref={root}>
      <button
        type="button"
        className={styles.trigger}
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={`Account: ${user.email ?? 'signed in'}`}
        onClick={() => {
          setOpen((current) => !current);
        }}
      >
        <UserRound size={15} aria-hidden />
        <span className={styles.email}>{user.email ?? 'Account'}</span>
        <ChevronDown size={14} aria-hidden />
      </button>
      {open && (
        <div id={menuId} className={styles.menu}>
          <p className={styles.who}>
            Signed in as
            <strong>{user.email ?? 'your account'}</strong>
          </p>
          <a className={styles.item} href={BRAND.privacyPath}>
            <Shield size={15} aria-hidden /> Privacy and security
          </a>
          <button type="button" className={styles.item} onClick={logOut}>
            <LogOut size={15} aria-hidden /> Log out
          </button>
          <button
            type="button"
            className={`${styles.item} ${styles.danger}`}
            onClick={() => {
              setOpen(false);
              setDeleting(true);
            }}
          >
            <Trash2 size={15} aria-hidden /> Delete account…
          </button>
        </div>
      )}
      {deleting && (
        <DeleteAccountDialog
          user={user}
          onClose={() => {
            setDeleting(false);
          }}
        />
      )}
    </div>
  );
}
