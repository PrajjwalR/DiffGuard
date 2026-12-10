import { createContext, use, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { setAuthTokenProvider } from '../api/client';
import { firebaseConfigFrom, FirebaseConfigError } from './config';
import type { AuthService, AuthUser } from './types';

export type AuthState =
  | { status: 'loading' }
  /** No accounts in this build (no Firebase configuration): the reviewer is open. */
  | { status: 'local' }
  | { status: 'signed-out' }
  | { status: 'signed-in'; user: AuthUser }
  | { status: 'error'; message: string };

interface AuthContextValue {
  state: AuthState;
  /** `null` until loaded, and in local mode. */
  service: AuthService | null;
  /** Replaces the user after `refreshUser` (e.g. the email was just verified). */
  setUser: (user: AuthUser | null) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

let servicePromise: Promise<AuthService | null> | null = null;

/** The Firebase SDK is a separate chunk, loaded only on pages that need accounts. */
export function loadAuthService(): Promise<AuthService | null> {
  servicePromise ??= (async () => {
    const config = firebaseConfigFrom(import.meta.env);
    if (!config) return null;
    const { createFirebaseAuthService } = await import('./firebase-service');
    return createFirebaseAuthService(config);
  })();
  return servicePromise;
}

export function AuthProvider({
  children,
  load = loadAuthService,
}: {
  children: ReactNode;
  /** Tests pass a fake service. */
  load?: () => Promise<AuthService | null>;
}) {
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  const [service, setService] = useState<AuthService | null>(null);

  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    let active = true;
    load().then(
      (loaded) => {
        if (!active) return;
        if (!loaded) {
          setState({ status: 'local' });
          return;
        }
        setService(loaded);
        // Every API call carries the user's ID token; the API verifies it (ADR-060).
        setAuthTokenProvider((forceRefresh) => loaded.getIdToken(forceRefresh));
        unsubscribe = loaded.onUserChanged((user) => {
          setState(user ? { status: 'signed-in', user } : { status: 'signed-out' });
        });
      },
      (error: unknown) => {
        if (!active) return;
        setState({
          status: 'error',
          message:
            error instanceof FirebaseConfigError
              ? error.message
              : 'The sign-in service could not be loaded. Check your connection and reload.',
        });
      },
    );
    return () => {
      active = false;
      unsubscribe?.();
      setAuthTokenProvider(null);
    };
  }, [load]);

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      service,
      setUser: (user) => {
        setState(user ? { status: 'signed-in', user } : { status: 'signed-out' });
      },
    }),
    [state, service],
  );
  return <AuthContext value={value}>{children}</AuthContext>;
}

export function useAuth(): AuthContextValue {
  const value = use(AuthContext);
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>');
  return value;
}
