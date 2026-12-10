/* eslint-disable @typescript-eslint/require-await -- async to match AuthService; a fake awaits nothing. */
import type { AuthService, AuthUser, Reauthentication } from '../auth/types';

interface Account {
  uid: string;
  email: string;
  password: string | null;
  emailVerified: boolean;
}

const firebaseError = (code: string) => Object.assign(new Error(code), { code });

/**
 * An in-memory stand-in for Firebase Authentication, for tests only. It
 * behaves like the real service where the app depends on it: sessions, email
 * verification, re-authentication before deletion, and error codes.
 */
export function createFakeAuth() {
  const accounts = new Map<string, Account>();
  const listeners = new Set<(user: AuthUser | null) => void>();
  let current: Account | null = null;
  let recentlyAuthenticated = false;
  let nextUid = 1;
  const calls: string[] = [];

  const toUser = (account: Account | null): AuthUser | null =>
    account && {
      uid: account.uid,
      email: account.email,
      emailVerified: account.emailVerified,
      methods: account.password === null ? ['google'] : ['password'],
    };
  const emit = () => {
    for (const listener of listeners) listener(toUser(current));
  };
  const signedIn = () => {
    if (!current) throw firebaseError('auth/no-user');
    return current;
  };

  const service: AuthService = {
    onUserChanged: (listener) => {
      listeners.add(listener);
      listener(toUser(current));
      return () => {
        listeners.delete(listener);
      };
    },
    signUp: async (email, password) => {
      calls.push(`signUp:${email}`);
      if (accounts.has(email)) throw firebaseError('auth/email-already-in-use');
      const account = { uid: `uid-${nextUid++}`, email, password, emailVerified: false };
      accounts.set(email, account);
      current = account;
      recentlyAuthenticated = true;
      calls.push('sendEmailVerification');
      emit();
    },
    signIn: async (email, password) => {
      calls.push(`signIn:${email}`);
      const account = accounts.get(email);
      if (!account || account.password !== password) throw firebaseError('auth/invalid-credential');
      current = account;
      recentlyAuthenticated = true;
      emit();
    },
    signInWithGoogle: async () => {
      calls.push('signInWithGoogle');
      const email = 'google.user@example.com';
      const account = accounts.get(email) ?? {
        uid: `uid-${nextUid++}`,
        email,
        password: null,
        emailVerified: true,
      };
      accounts.set(email, account);
      current = account;
      recentlyAuthenticated = true;
      emit();
    },
    sendEmailVerification: async () => {
      signedIn();
      calls.push('sendEmailVerification');
    },
    refreshUser: async () => toUser(signedIn()),
    sendPasswordReset: async (email) => {
      calls.push(`sendPasswordReset:${email}`);
    },
    signOut: async () => {
      calls.push('signOut');
      current = null;
      recentlyAuthenticated = false;
      emit();
    },
    reauthenticate: async (proof: Reauthentication) => {
      const account = signedIn();
      calls.push(`reauthenticate:${proof.method}`);
      if (proof.method === 'password' && proof.password !== account.password) {
        throw firebaseError('auth/invalid-credential');
      }
      recentlyAuthenticated = true;
    },
    deleteAccount: async () => {
      const account = signedIn();
      if (!recentlyAuthenticated) throw firebaseError('auth/requires-recent-login');
      calls.push(`deleteAccount:${account.email}`);
      accounts.delete(account.email);
      current = null;
      emit();
    },
    getIdToken: async (forceRefresh = false) => {
      calls.push(forceRefresh ? 'getIdToken:fresh' : 'getIdToken');
      return current ? `token-for-${current.uid}` : null;
    },
  };

  return {
    service,
    calls,
    accounts,
    /** Simulates the user clicking the link in the verification email. */
    verifyEmail: (email: string) => {
      const account = accounts.get(email);
      if (account) account.emailVerified = true;
    },
    addAccount: (email: string, password: string, emailVerified = true) => {
      accounts.set(email, { uid: `uid-${nextUid++}`, email, password, emailVerified });
    },
  };
}
