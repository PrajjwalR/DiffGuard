import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError } from './errors.js';
import { createMemoryStore, hashedId } from './rate-limit-store.js';
import type { RateLimitStore } from './rate-limit-store.js';

/**
 * Abuse limits for a public server (ADR-058, ADR-061). With Bring Your Own
 * Key nobody can spend our AI budget, but anyone can spend our compute and
 * bandwidth. Three layers:
 *  - every request, per client IP per minute, in memory: a cheap flood guard
 *    that runs before token verification;
 *  - AI requests, per signed-in user (per IP without accounts), per minute
 *    and per day, in the rate-limit store (shared across instances when one
 *    is configured);
 *  - AI calls in flight, per instance: protects this instance's memory.
 */
export interface AbuseLimits {
  perMinute: number;
  aiPerMinute: number;
  aiPerDay: number;
  maxConcurrentAi: number;
}

/** Routes that call an AI provider (each is slow and holds a connection to the provider). */
const AI_ROUTES = new Set(['/api/review', '/api/investigate', '/api/provider/check']);
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const isAiRoute = (request: FastifyRequest) =>
  request.method === 'POST' && AI_ROUTES.has(request.url.split('?')[0] ?? '');

const secondsUntilWindowEnds = (time: number, windowMs: number) =>
  String(Math.max(1, Math.ceil((windowMs - (time % windowMs)) / 1000)));

/** Registers the per-IP limit. Call before the auth hook, so floods never reach verification. */
export function registerClientLimit(
  app: FastifyInstance,
  perMinute: number,
  now: () => number = Date.now,
): void {
  const store = createMemoryStore(now);
  app.addHook('onRequest', async (request, reply) => {
    const time = now();
    const window = Math.floor(time / MINUTE_MS);
    if ((await store.hit(`ip:${request.ip}:${window}`, MINUTE_MS)) > perMinute) {
      reply.header('Retry-After', secondsUntilWindowEnds(time, MINUTE_MS));
      throw new ApiError(
        429,
        'TOO_MANY_REQUESTS',
        'Too many requests from your network. Wait a minute and try again.',
        { retryable: true },
      );
    }
  });
}

/** Registers the AI limits. Call after the auth hook, so they count per verified user. */
export function registerAiLimits(
  app: FastifyInstance,
  limits: Pick<AbuseLimits, 'aiPerMinute' | 'aiPerDay' | 'maxConcurrentAi'>,
  store: RateLimitStore = createMemoryStore(),
  now: () => number = Date.now,
): void {
  let inFlight = 0;

  app.addHook('onRequest', async (request, reply) => {
    if (!isAiRoute(request)) return;
    // The verified user ID from the token (ADR-060); the client IP only without accounts.
    const who = request.user ? `u:${hashedId(request.user.uid)}` : `ip:${hashedId(request.ip)}`;
    const time = now();
    const [minute, day] = await Promise.all([
      store.hit(`rl:ai:m:${who}:${Math.floor(time / MINUTE_MS)}`, MINUTE_MS),
      store.hit(`rl:ai:d:${who}:${Math.floor(time / DAY_MS)}`, DAY_MS),
    ]);
    if (minute > limits.aiPerMinute) {
      reply.header('Retry-After', secondsUntilWindowEnds(time, MINUTE_MS));
      throw new ApiError(
        429,
        'TOO_MANY_REQUESTS',
        'Too many AI requests. Wait a minute and try again.',
        { retryable: true },
      );
    }
    if (day > limits.aiPerDay) {
      reply.header('Retry-After', secondsUntilWindowEnds(time, DAY_MS));
      throw new ApiError(
        429,
        'DAILY_LIMIT_REACHED',
        'You have reached today’s limit of AI requests. It resets at midnight UTC.',
        { retryable: false },
      );
    }
    if (inFlight >= limits.maxConcurrentAi) {
      reply.header('Retry-After', '10');
      throw new ApiError(
        503,
        'SERVER_BUSY',
        'The server is busy with other reviews. Try again shortly.',
        { retryable: true },
      );
    }
    inFlight += 1;
    // `close` fires once the response ends or the client goes away, so the slot is always freed.
    let released = false;
    reply.raw.once('close', () => {
      if (released) return;
      released = true;
      inFlight -= 1;
    });
  });
}
