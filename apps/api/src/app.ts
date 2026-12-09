import type { AiProvider } from '@ai-code-reviewer/review-engine';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AppConfig } from './config.js';
import { registerErrorHandling } from './errors.js';
import { registerHostCheck } from './host-check.js';
import { registerCompareRoutes } from './routes/compare.js';
import { registerContextRoutes } from './routes/context.js';
import { registerHealthRoutes } from './routes/health.js';
import type { AiStatus } from './routes/health.js';
import { registerInvestigateRoutes } from './routes/investigate.js';
import { registerReviewRoutes } from './routes/review.js';

export interface AppDependencies {
  /** AI provider for reviews; `null`/absent means reviews are not configured. */
  reviewProvider?: AiProvider | null;
  reviewTimeoutMs?: number;
  /** Backoff base before an automatic retry (ADR-019); tests pass 0. */
  retryBaseDelayMs?: number;
  /** Host names accepted besides loopback (ADR-056), e.g. a configured `HOST`. */
  allowedHosts?: readonly string[];
  /** Provider and model reported by `GET /api/health` so the UI can show them. */
  aiStatus?: AiStatus;
}

/**
 * Builds a fully configured Fastify instance without binding to a port.
 * Tests use this with `app.inject()` and a fake provider; `server.ts` wires
 * the real provider from config.
 */
export function buildApp(
  config: Pick<AppConfig, 'LOG_LEVEL'>,
  dependencies: AppDependencies = {},
): FastifyInstance {
  const app = Fastify({ logger: { level: config.LOG_LEVEL } });

  registerErrorHandling(app);
  registerHostCheck(app, dependencies.allowedHosts);
  registerHealthRoutes(app, dependencies.aiStatus);
  registerCompareRoutes(app);
  registerContextRoutes(app);
  registerReviewRoutes(app, {
    provider: dependencies.reviewProvider ?? null,
    timeoutMs: dependencies.reviewTimeoutMs,
    retryBaseDelayMs: dependencies.retryBaseDelayMs,
  });
  registerInvestigateRoutes(app, {
    provider: dependencies.reviewProvider ?? null,
    timeoutMs: dependencies.reviewTimeoutMs,
    retryBaseDelayMs: dependencies.retryBaseDelayMs,
  });

  return app;
}
