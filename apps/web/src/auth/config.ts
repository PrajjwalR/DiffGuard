/**
 * Firebase web configuration from build-time variables (`VITE_FIREBASE_*`).
 * These identify the Firebase project; they are public by design and not
 * secrets. Without them the app runs in local mode: no accounts, the reviewer
 * opens directly (development and self-hosting on one's own machine).
 */
export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  /** `127.0.0.1:9099` in development and tests: talk to the Auth Emulator instead. */
  emulatorHost: string | undefined;
}

type Env = Record<string, string | boolean | undefined>;

const read = (env: Env, name: string) => {
  const value = env[name];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
};

export class FirebaseConfigError extends Error {}

/** `null` in local mode; throws when the configuration is only partly set. */
export function firebaseConfigFrom(env: Env): FirebaseWebConfig | null {
  const values = {
    apiKey: read(env, 'VITE_FIREBASE_API_KEY'),
    authDomain: read(env, 'VITE_FIREBASE_AUTH_DOMAIN'),
    projectId: read(env, 'VITE_FIREBASE_PROJECT_ID'),
    appId: read(env, 'VITE_FIREBASE_APP_ID'),
  };
  const missing = Object.entries(values).filter(([, value]) => value === undefined);
  if (missing.length === 4) return null;
  if (missing.length > 0) {
    throw new FirebaseConfigError(
      `Incomplete Firebase configuration: set ${missing
        .map(([name]) => `VITE_FIREBASE_${name.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`)
        .join(', ')}.`,
    );
  }
  return {
    apiKey: values.apiKey ?? '',
    authDomain: values.authDomain ?? '',
    projectId: values.projectId ?? '',
    appId: values.appId ?? '',
    emulatorHost: read(env, 'VITE_FIREBASE_AUTH_EMULATOR_HOST'),
  };
}

/** True when this build has accounts. Cheap: reads build variables, loads no SDK. */
export function isAuthConfigured(env: Env = import.meta.env): boolean {
  try {
    return firebaseConfigFrom(env) !== null;
  } catch {
    return true;
  }
}
