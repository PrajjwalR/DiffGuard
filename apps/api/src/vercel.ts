import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { describeAiConfig } from './providers/index.js';
import {
  authFromConfig,
  limitsFromConfig,
  logSecuritySetup,
  rateLimitStoreFromConfig,
} from './runtime.js';

/**
 * The API as one Vercel Function (ADR-062). Vercel serves the web app as
 * static files and sends `/api/*` here; this hands each Node request to
 * Fastify, built once per instance and reused while the instance is warm.
 *
 * On Vercel the configuration is stricter (config.ts): accounts required,
 * users bring their own AI keys, no emulator, AI time budget within the
 * function's limit. The host check is off: Vercel only routes requests for
 * this deployment's own domains here.
 */
export function createVercelApp(env: NodeJS.ProcessEnv = process.env): FastifyInstance {
  // Bring Your Own Key is the default here; the server refuses a server key (config.ts).
  // The web build's project ID (public) serves the API too, unless set separately.
  const config = loadConfig({
    AI_KEY_SOURCE: 'user',
    ...env,
    FIREBASE_PROJECT_ID: env.FIREBASE_PROJECT_ID ?? env.VITE_FIREBASE_PROJECT_ID,
    VERCEL: env.VERCEL ?? '1',
  });
  const auth = authFromConfig(config);
  let reportStoreError: (error: unknown) => void = () => undefined;
  const rateLimitStore = rateLimitStoreFromConfig(config, (error) => {
    reportStoreError(error);
  });
  const app = buildApp(config, {
    ...(auth ? { auth } : {}),
    userKeys: config,
    reviewTimeoutMs: config.AI_REVIEW_TIMEOUT_MS,
    hostCheck: false,
    hosting: {
      // Vercel's edge terminates TLS and sets X-Forwarded-For to the real client address.
      trustProxy: true,
      limits: limitsFromConfig(config),
      ...(rateLimitStore ? { rateLimitStore } : {}),
    },
    aiStatus: describeAiConfig(config, null),
  });
  reportStoreError = (error) => {
    app.log.warn(
      { err: error instanceof Error ? error.message : 'unknown' },
      'Rate-limit store unavailable; counting in memory on this instance',
    );
  };
  logSecuritySetup(app, config, { ...(auth ? { auth } : {}) }, rateLimitStore);
  return app;
}

/** Query parameter the Vercel route adds with the original path below `/api` (vercel-build.mjs). */
export const ROUTE_PARAM = '__route';

/**
 * The URL Fastify should see. Vercel rewrites `/api/<path>` to the function
 * at `/api` and adds `__route=/<path>`; whether `req.url` then shows the
 * original path or `/api`, this restores `/api/<path>?<original query>`.
 */
export function originalUrl(url: string): string {
  const parsed = new URL(url, 'http://function.invalid');
  const route = parsed.searchParams.get(ROUTE_PARAM);
  if (route === null) return url;
  parsed.searchParams.delete(ROUTE_PARAM);
  const path =
    parsed.pathname === '/api' && /^\/[^/\\]/.test(route) ? `/api${route}` : parsed.pathname;
  const query = parsed.searchParams.toString();
  return `${path}${query ? `?${query}` : ''}`;
}

let ready: Promise<FastifyInstance> | undefined;

/** Vercel's Node.js handler signature: plain `IncomingMessage` and `ServerResponse`. */
export default async function handler(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  ready ??= (async () => {
    const app = createVercelApp();
    await app.ready();
    return app;
  })().catch((error: unknown) => {
    // A configuration error must fail every request clearly, but a later instance can retry.
    ready = undefined;
    throw error;
  });
  const app = await ready;
  request.url = originalUrl(request.url ?? '/');
  app.server.emit('request', request, response);
}
