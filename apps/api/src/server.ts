import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createReviewProvider, describeAiConfig } from './providers/index.js';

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
  const reviewProvider = createReviewProvider(config);
  const app = buildApp(config, {
    reviewProvider,
    reviewTimeoutMs: config.AI_REVIEW_TIMEOUT_MS,
    allowedHosts: [config.HOST],
    aiStatus: describeAiConfig(config, reviewProvider),
  });
  if (reviewProvider) {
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
