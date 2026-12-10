/**
 * The Firebase Auth Emulator setup for `pnpm e2e:auth` (ADR-060). A `demo-`
 * project ID needs no real Firebase project, account, or credentials; the
 * emulator runs locally and sends no email.
 */
export const PROJECT_ID = 'demo-diffguard';
export const EMULATOR_HOST = '127.0.0.1:9199';
export const APP_PORT = 3196;

/** The web build's variables: public Firebase identifiers plus the emulator. */
export const WEB_ENV = {
  VITE_FIREBASE_API_KEY: 'demo-api-key',
  VITE_FIREBASE_AUTH_DOMAIN: `${PROJECT_ID}.firebaseapp.com`,
  VITE_FIREBASE_PROJECT_ID: PROJECT_ID,
  VITE_FIREBASE_APP_ID: '1:000000000000:web:0000000000000000',
  VITE_FIREBASE_AUTH_EMULATOR_HOST: EMULATOR_HOST,
};
