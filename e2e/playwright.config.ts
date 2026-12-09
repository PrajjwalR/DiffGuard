import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests in real Chromium, Firefox, and WebKit (Safari's engine)
 * against the production web build and a local API with **no AI provider**:
 * every review request is answered inside the browser by the test, so these
 * tests can never make a paid AI call. Run with `pnpm e2e`.
 */
const API_PORT = 3191;
const WEB_PORT = 4191;
const desktop = { viewport: { width: 1440, height: 900 } };

export default defineConfig({
  testDir: '.',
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
