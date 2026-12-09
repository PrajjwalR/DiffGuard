import type { AiProvider } from '@ai-code-reviewer/review-engine';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AppConfig } from './config.js';
import { registerErrorHandling } from './errors.js';
import { registerAbuseLimits } from './abuse-limits.js';
import type { AbuseLimits } from './abuse-limits.js';
import { registerHostCheck } from './host-check.js';
import { cspForBuild, registerSecurityHeaders, registerWebApp } from './hosting.js';
import { registerCompareRoutes } from './routes/compare.js';
import { registerContextRoutes } from './routes/context.js';
import { registerHealthRoutes } from './routes/health.js';
import type { AiStatus } from './routes/health.js';
import { registerInvestigateRoutes } from './routes/investigate.js';
import { registerProviderRoutes } from './routes/provider.js';
import { registerReviewRoutes } from './routes/review.js';
import { createUserKeyResolver } from './providers/user-keys.js';
import { AI_KEY_HEADERS } from '@ai-code-reviewer/shared';

export interface AppDependencies {
  /** AI provider for reviews (server key); `null`/absent means reviews are not configured. */
  reviewProvider?: AiProvider | null;
  /** Tests capture log lines here to prove that keys never reach the logs. */
  logStream?: { write: (line: string) => void };
  /** Bring Your Own Key (ADR-057): each request's provider is built from the user's headers. */
  userKeys?: AppConfig;
  reviewTimeoutMs?: number;
  /** Backoff base before an automatic retry (ADR-019); tests pass 0. */
  retryBaseDelayMs?: number;
  /** Host names accepted besides loopback (ADR-056), e.g. a configured `HOST`. */
  allowedHosts?: readonly string[];
  /** Provider and model reported by `GET /api/health` so the UI can show them. */
  aiStatus?: AiStatus;
  /** Public hosting (ADR-058). Absent in most tests. */
  hosting?: {
    /** Serve the built web app from here, with its Content Security Policy. */
    webDistDir?: string | undefined;
    /** Behind a TLS-terminating proxy: trust `X-Forwarded-*` for client IP and protocol. */
    trustProxy?: boolean;
    limits?: AbuseLimits;
    /** Whole-request time limit (slow clients included); 0 disables it. */
    requestTimeoutMs?: number;
  };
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
  const hosting = dependencies.hosting ?? {};
  const app = Fastify({
    trustProxy: hosting.trustProxy ?? false,
    requestTimeout: hosting.requestTimeoutMs ?? 0,
    logger: {
      level: config.LOG_LEVEL,
      // Request headers are not logged by default; redact the key header anyway (ADR-057).
      redact: {
        paths: [`req.headers["${AI_KEY_HEADERS.apiKey}"]`, 'req.headers.authorization'],
        censor: '[redacted]',
      },
      ...(dependencies.logStream ? { stream: dependencies.logStream } : {}),
    },
  });
  const userKeys = dependencies.userKeys;
  const keySource = userKeys ? 'user' : 'server';
  const resolveProvider = userKeys
    ? createUserKeyResolver(userKeys)
    : () => dependencies.reviewProvider ?? null;

  registerErrorHandling(app);
  registerHostCheck(app, dependencies.allowedHosts);
  if (hosting.limits) registerAbuseLimits(app, hosting.limits);
  registerSecurityHeaders(app, hosting.webDistDir ? cspForBuild(hosting.webDistDir) : null);
  if (hosting.webDistDir) registerWebApp(app, hosting.webDistDir);
  registerHealthRoutes(app, dependencies.aiStatus);
  registerCompareRoutes(app);
  registerContextRoutes(app);
  registerReviewRoutes(app, {
    resolveProvider,
    keySource,
    timeoutMs: dependencies.reviewTimeoutMs,
    retryBaseDelayMs: dependencies.retryBaseDelayMs,
  });
  registerInvestigateRoutes(app, {
    resolveProvider,
    keySource,
    timeoutMs: dependencies.reviewTimeoutMs,
    retryBaseDelayMs: dependencies.retryBaseDelayMs,
  });

  registerProviderRoutes(app, userKeys ?? null);

  return app;
}
