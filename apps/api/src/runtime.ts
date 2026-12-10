import type { FastifyInstance } from 'fastify';
import type { AppDependencies } from './app.js';
import { createEmulatorTokenVerifier, createFirebaseTokenVerifier } from './auth.js';
import type { TokenVerifier } from './auth.js';
import type { AppConfig } from './config.js';
import { createUpstashStore, withMemoryFallback } from './rate-limit-store.js';
import type { RateLimitStore } from './rate-limit-store.js';

/** Token verification from configuration (ADR-060); `undefined` means no accounts. */
export function authFromConfig(config: AppConfig): TokenVerifier | undefined {
  if (!config.FIREBASE_PROJECT_ID) return undefined;
  return config.FIREBASE_AUTH_EMULATOR_HOST
    ? createEmulatorTokenVerifier({ projectId: config.FIREBASE_PROJECT_ID })
    : createFirebaseTokenVerifier({ projectId: config.FIREBASE_PROJECT_ID });
}

/** The shared rate-limit store when configured (ADR-061); otherwise limits count in memory. */
export function rateLimitStoreFromConfig(
  config: AppConfig,
  onError: (error: unknown) => void,
): RateLimitStore | undefined {
  if (!config.UPSTASH_REDIS_REST_URL || !config.UPSTASH_REDIS_REST_TOKEN) return undefined;
  return withMemoryFallback(
    createUpstashStore({
      url: config.UPSTASH_REDIS_REST_URL,
      token: config.UPSTASH_REDIS_REST_TOKEN,
    }),
    onError,
  );
}

export function limitsFromConfig(config: AppConfig) {
  return {
    perMinute: config.RATE_LIMIT_PER_MINUTE,
    aiPerMinute: config.RATE_LIMIT_AI_PER_MINUTE,
    aiPerDay: config.RATE_LIMIT_AI_PER_DAY,
    maxConcurrentAi: config.MAX_CONCURRENT_AI,
  };
}

/** One startup line about accounts and limits: names and kinds only, never credentials. */
export function logSecuritySetup(
  app: FastifyInstance,
  config: AppConfig,
  dependencies: Pick<AppDependencies, 'auth'>,
  store: RateLimitStore | undefined,
): void {
  if (dependencies.auth) {
    app.log.info(
      {
        auth: {
          projectId: config.FIREBASE_PROJECT_ID,
          emulator: Boolean(config.FIREBASE_AUTH_EMULATOR_HOST),
        },
      },
      'Firebase Authentication required on every API route except /api/health',
    );
  } else {
    app.log.warn(
      'No accounts: FIREBASE_PROJECT_ID is unset, so the API answers anyone who can reach it. Use this for local development only.',
    );
  }
  app.log.info({ rateLimitStore: store?.kind ?? 'memory' }, 'AI rate limits configured');
}
