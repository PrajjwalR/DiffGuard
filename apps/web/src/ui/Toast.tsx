import { Check } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import styles from './Toast.module.css';

type Notify = (message: string) => void;

const ToastContext = createContext<Notify>(() => undefined);

/** Brief confirmations ("Copied", "Example loaded"). Announced politely to screen readers. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
    },
    [],
  );

  const notify = useCallback<Notify>((next) => {
    setMessage(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setMessage(null);
    }, 2200);
  }, []);

  return (
    <ToastContext.Provider value={notify}>
      {children}
      <div className={styles.region} role="status" aria-live="polite">
        {message && (
          <div className={styles.toast}>
            <Check size={14} aria-hidden /> {message}
          </div>
        )}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
