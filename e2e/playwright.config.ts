import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests in real Chromium, Firefox, and WebKit (Safari's engine)
 * against the production web build and a local API with **no AI provider**:
 * every review request is answered inside the browser by the test, so these
 * tests can never make a paid AI call. Run with `pnpm e2e`.
 */
const API_PORT = 3191;
const WEB_PORT = 4191;
/** Production mode (ADR-057, ADR-058): the API serves the web build, users bring keys. */
export const PRODUCTION_PORT = 3192;
const FAKE_PROVIDER_PORT = 3193;
const desktop = { viewport: { width: 1440, height: 900 } };

export default defineConfig({
  testDir: '.',
  // Accounts run against the Firebase Auth Emulator with their own servers: `pnpm e2e:auth`.
  testIgnore: 'auth/**',
  outputDir: './test-results',
  timeout: 60_000,
  fullyParallel: true,
  forbidOnly: true,
  // Large-repository measurements run only with `pnpm e2e:perf`.
  ...(process.argv.some((arg) => arg.includes('@perf')) ? {} : { grepInvert: /@perf/ }),
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${WEB_PORT}`, trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], ...desktop } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'], ...desktop } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], ...desktop } },
  ],
  webServer: [
    {
      // From the repository root, where there is no `.env`; keys are blanked as well.
      command: `apps/api/node_modules/.bin/tsx --conditions=source apps/api/src/server.ts`,
      cwd: '..',
      url: `http://127.0.0.1:${API_PORT}/api/health`,
      env: {
        PORT: String(API_PORT),
        HOST: '127.0.0.1',
        LOG_LEVEL: 'warn',
        ANTHROPIC_API_KEY: '',
        GEMINI_API_KEY: '',
        RATE_LIMIT_PER_MINUTE: '5000',
        RATE_LIMIT_AI_PER_MINUTE: '500',
      },
      reuseExistingServer: false,
    },
    {
      // A local stand-in for Gemini and Anthropic: no real key or AI call, ever.
      command: `apps/api/node_modules/.bin/tsx e2e/fake-provider.ts`,
      cwd: '..',
      port: FAKE_PROVIDER_PORT,
      env: { FAKE_PROVIDER_PORT: String(FAKE_PROVIDER_PORT) },
      reuseExistingServer: false,
    },
    {
      // The production setup: one origin, the web build served with its CSP, user keys only.
      command: `apps/api/node_modules/.bin/tsx --conditions=source apps/api/src/server.ts`,
      cwd: '..',
      url: `http://127.0.0.1:${PRODUCTION_PORT}/api/health`,
      env: {
        PORT: String(PRODUCTION_PORT),
        HOST: '127.0.0.1',
        LOG_LEVEL: 'warn',
        AI_KEY_SOURCE: 'user',
        AI_PROVIDER: 'gemini',
        AI_REVIEW_MODEL: 'gemini-3.5-flash-lite',
        ANTHROPIC_API_KEY: '',
        GEMINI_API_KEY: '',
        WEB_DIST_DIR: 'apps/web/dist',
        GEMINI_BASE_URL: `http://127.0.0.1:${FAKE_PROVIDER_PORT}/gemini`,
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${FAKE_PROVIDER_PORT}/anthropic`,
        OPENAI_BASE_URL: `http://127.0.0.1:${FAKE_PROVIDER_PORT}/openai`,
        GROQ_BASE_URL: `http://127.0.0.1:${FAKE_PROVIDER_PORT}/groq`,
        // Three engines run in parallel from one address.
        RATE_LIMIT_PER_MINUTE: '5000',
        RATE_LIMIT_AI_PER_MINUTE: '500',
      },
      reuseExistingServer: false,
    },
    {
      command: `apps/web/node_modules/.bin/vite preview apps/web --port ${WEB_PORT} --strictPort --bypass-lock --host 127.0.0.1`,
      cwd: '..',
      url: `http://127.0.0.1:${WEB_PORT}`,
      env: { VITE_API_PROXY_TARGET: `http://127.0.0.1:${API_PORT}` },
      reuseExistingServer: false,
    },
  ],
});
