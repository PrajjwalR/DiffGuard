/** The signed-in user as the app sees it: no tokens, no provider internals. */
export interface AuthUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  /** Sign-in methods linked to the account; decides how to re-authenticate. */
  methods: readonly SignInMethod[];
}

export type SignInMethod = 'password' | 'google';

/** Proof of identity before a sensitive action (account deletion). */
export type Reauthentication = { method: 'password'; password: string } | { method: 'google' };

/**
 * Everything the app needs from the identity provider (ADR-059). The
 * Firebase implementation is in `firebase-service.ts`; tests use a fake.
 */
export interface AuthService {
  /** Calls `listener` with the current user now and after every change. */
  onUserChanged(listener: (user: AuthUser | null) => void): () => void;
  signUp(email: string, password: string): Promise<void>;
  signIn(email: string, password: string): Promise<void>;
  signInWithGoogle(): Promise<void>;
  sendEmailVerification(): Promise<void>;
  /** Re-reads the user (e.g. after they clicked the verification link) and refreshes the token. */
  refreshUser(): Promise<AuthUser | null>;
  sendPasswordReset(email: string): Promise<void>;
  signOut(): Promise<void>;
  reauthenticate(proof: Reauthentication): Promise<void>;
  /** Deletes the signed-in account; needs a recent sign-in (call `reauthenticate` first). */
  deleteAccount(): Promise<void>;
  /** A short-lived ID token for the API, or `null` when signed out. */
  getIdToken(forceRefresh?: boolean): Promise<string | null>;
}
