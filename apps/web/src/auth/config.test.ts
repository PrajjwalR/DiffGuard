import { describe, expect, it } from 'vitest';
import { firebaseConfigFrom, FirebaseConfigError } from './config';

const FULL = {
  VITE_FIREBASE_API_KEY: 'demo-key',
  VITE_FIREBASE_AUTH_DOMAIN: 'demo.firebaseapp.com',
  VITE_FIREBASE_PROJECT_ID: 'demo-diffguard',
  VITE_FIREBASE_APP_ID: '1:1:web:1',
};

describe('firebaseConfigFrom', () => {
  it('is local mode (null) without any Firebase variables', () => {
    expect(firebaseConfigFrom({})).toBeNull();
    expect(firebaseConfigFrom({ VITE_FIREBASE_API_KEY: '  ' })).toBeNull();
  });

  it('reads a complete configuration and the optional emulator host', () => {
    expect(
      firebaseConfigFrom({ ...FULL, VITE_FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' }),
    ).toEqual({
      apiKey: 'demo-key',
      authDomain: 'demo.firebaseapp.com',
      projectId: 'demo-diffguard',
      appId: '1:1:web:1',
      emulatorHost: '127.0.0.1:9099',
    });
  });

  it('refuses a partial configuration, naming what is missing', () => {
    const { VITE_FIREBASE_APP_ID: _omitted, ...partial } = FULL;
    expect(() => firebaseConfigFrom(partial)).toThrow(FirebaseConfigError);
    expect(() => firebaseConfigFrom(partial)).toThrow('VITE_FIREBASE_APP_ID');
  });
});
