import { defineConfig, devices } from '@playwright/test';
import { APP_PORT, EMULATOR_HOST, PROJECT_ID, WEB_ENV } from './env.js';

/**
 * Accounts end to end with the real Firebase client SDK against the Firebase
 * Auth Emulator (no real project, account, or email), the API verifying
 * emulator tokens, and the production setup (one origin, CSP). Chromium only:
 * the main suite covers the three engines. Run with `pnpm e2e:auth`.
 */
export default defineConfig({
  testDir: '.',
  outputDir: '../test-results/auth',
  timeout: 60_000,
  forbidOnly: true,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${APP_PORT}`, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: `npx -y firebase-tools@15.39.0 emulators:start --only auth --project ${PROJECT_ID}`,
      cwd: '../..',
      url: `http://${EMULATOR_HOST}/`,
      timeout: 180_000,
      reuseExistingServer: false,
    },
    {
      command: 'apps/api/node_modules/.bin/tsx --conditions=source apps/api/src/server.ts',
      cwd: '../..',
      url: `http://127.0.0.1:${APP_PORT}/api/health`,
      env: {
        PORT: String(APP_PORT),
        HOST: '127.0.0.1',
        LOG_LEVEL: 'warn',
        AI_KEY_SOURCE: 'user',
        ANTHROPIC_API_KEY: '',
        GEMINI_API_KEY: '',
        WEB_DIST_DIR: 'e2e/.auth-web',
        FIREBASE_PROJECT_ID: PROJECT_ID,
        FIREBASE_AUTH_DOMAIN: WEB_ENV.VITE_FIREBASE_AUTH_DOMAIN,
        FIREBASE_AUTH_EMULATOR_HOST: EMULATOR_HOST,
      },
      reuseExistingServer: false,
    },
  ],
});
