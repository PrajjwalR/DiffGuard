import { resolve } from 'node:path';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createReviewProvider, describeAiConfig } from './providers/index.js';
import {
  authFromConfig,
  limitsFromConfig,
  logSecuritySetup,
  rateLimitStoreFromConfig,
} from './runtime.js';

/** Loads `.env` from the working directory when present; real env vars take precedence. */
function loadDotEnvIfPresent(): void {
  try {
    process.loadEnvFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const config = loadConfig();
  const userKeys = config.AI_KEY_SOURCE === 'user';
  const reviewProvider = userKeys ? null : createReviewProvider(config);
  const auth = authFromConfig(config);
  let reportStoreError: (error: unknown) => void = () => undefined;
  const rateLimitStore = rateLimitStoreFromConfig(config, (error) => {
    reportStoreError(error);
  });
  const app = buildApp(config, {
    ...(auth ? { auth } : {}),
    reviewProvider,
    ...(userKeys ? { userKeys: config } : {}),
    reviewTimeoutMs: config.AI_REVIEW_TIMEOUT_MS,
    allowedHosts: [config.HOST, ...config.ALLOWED_HOSTS],
    hosting: {
      webDistDir: config.WEB_DIST_DIR ? resolve(config.WEB_DIST_DIR) : undefined,
      trustProxy: config.TRUST_PROXY,
      limits: limitsFromConfig(config),
      ...(rateLimitStore ? { rateLimitStore } : {}),
      firebaseAuthDomain: config.FIREBASE_AUTH_DOMAIN,
      firebaseEmulatorHost: config.FIREBASE_AUTH_EMULATOR_HOST,
      // The AI time budget plus time to upload, answer, and download.
      requestTimeoutMs: config.AI_REVIEW_TIMEOUT_MS + 60_000,
    },
    aiStatus: describeAiConfig(config, reviewProvider),
  });
  reportStoreError = (error) => {
    app.log.warn(
      { err: error instanceof Error ? error.message : 'unknown' },
      'Rate-limit store unavailable; counting in memory on this instance',
    );
  };
  logSecuritySetup(app, config, { ...(auth ? { auth } : {}) }, rateLimitStore);
  if (userKeys) {
    app.log.info("AI reviews use each user's own API key (AI_KEY_SOURCE=user); no server key");
  } else if (reviewProvider) {
    app.log.info(
      { provider: reviewProvider.name, model: reviewProvider.model },
      'AI review enabled',
    );
  } else {
    app.log.warn(
      'AI review disabled: no provider credentials configured (see apps/api/.env.example)',
    );
  }

  const shutdown = (signal: NodeJS.Signals): void => {
    app.log.info({ signal }, 'Shutting down');
    app.close().then(
      () => process.exit(0),
      (error: unknown) => {
        app.log.error({ err: error }, 'Error during shutdown');
        process.exit(1);
      },
    );
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  await app.listen({ host: config.HOST, port: config.PORT });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
