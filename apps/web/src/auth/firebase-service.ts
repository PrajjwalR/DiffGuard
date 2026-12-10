import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserPopupRedirectResolver,
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  deleteUser,
  EmailAuthProvider,
  GoogleAuthProvider,
  initializeAuth,
  onIdTokenChanged,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import type { Auth, User } from 'firebase/auth';
import type { FirebaseWebConfig } from './config';
import type { AuthService, AuthUser, SignInMethod } from './types';

function toAuthUser(user: User | null): AuthUser | null {
  if (!user) return null;
  const methods = user.providerData.flatMap((info): SignInMethod[] => {
    if (info.providerId === 'password') return ['password'];
    if (info.providerId === 'google.com') return ['google'];
    return [];
  });
  return { uid: user.uid, email: user.email, emailVerified: user.emailVerified, methods };
}

function signedIn(auth: Auth): User {
  if (!auth.currentUser) throw Object.assign(new Error('Not signed in'), { code: 'auth/no-user' });
  return auth.currentUser;
}

/** Where verification and reset emails send people back to. */
const continueUrl = (path: string) => ({ url: `${window.location.origin}${path}` });

/**
 * Firebase Authentication with the client SDK only (ADR-059). No Admin
 * credentials ever reach the browser. Sessions persist in this browser's
 * IndexedDB (Firebase's default) until the user logs out.
 */
export function createFirebaseAuthService(config: FirebaseWebConfig): AuthService {
  const app = initializeApp({
    apiKey: config.apiKey,
    authDomain: config.authDomain,
    projectId: config.projectId,
    appId: config.appId,
  });
  const auth = initializeAuth(app, {
    persistence: browserLocalPersistence,
    popupRedirectResolver: browserPopupRedirectResolver,
  });
  if (config.emulatorHost) {
    connectAuthEmulator(auth, `http://${config.emulatorHost}`, { disableWarnings: true });
  }
  auth.useDeviceLanguage();
  const google = new GoogleAuthProvider();
  google.setCustomParameters({ prompt: 'select_account' });

  return {
    onUserChanged: (listener) =>
      // Token changes include email verification taking effect after a refresh.
      onIdTokenChanged(auth, (user) => {
        listener(toAuthUser(user));
      }),
    signUp: async (email, password) => {
      const { user } = await createUserWithEmailAndPassword(auth, email, password);
      await sendEmailVerification(user, continueUrl('/app'));
    },
    signIn: async (email, password) => {
      await signInWithEmailAndPassword(auth, email, password);
    },
    signInWithGoogle: async () => {
      await signInWithPopup(auth, google);
    },
    sendEmailVerification: () => sendEmailVerification(signedIn(auth), continueUrl('/app')),
    refreshUser: async () => {
      const user = signedIn(auth);
      await user.reload();
      // A fresh token carries the new `email_verified` claim to the API.
      await user.getIdToken(true);
      return toAuthUser(auth.currentUser);
    },
    sendPasswordReset: (email) => sendPasswordResetEmail(auth, email, continueUrl('/login')),
    signOut: () => signOut(auth),
    reauthenticate: async (proof) => {
      const user = signedIn(auth);
      if (proof.method === 'google') {
        await reauthenticateWithPopup(user, google);
        return;
      }
      await reauthenticateWithCredential(
        user,
        EmailAuthProvider.credential(user.email ?? '', proof.password),
      );
    },
    deleteAccount: () => deleteUser(signedIn(auth)),
    getIdToken: async (forceRefresh = false) =>
      auth.currentUser ? auth.currentUser.getIdToken(forceRefresh) : null,
  };
}
