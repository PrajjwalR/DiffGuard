import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError } from './errors.js';

/**
 * Abuse limits for a public server (ADR-058). With Bring Your Own Key nobody
 * can spend our AI budget, but anyone can spend our CPU, memory, and
 * bandwidth, so requests are limited per client IP (fixed one-minute
 * windows, in memory: one instance needs no shared store), AI routes more
 * strictly, and AI calls in flight are capped across all clients.
 */
export interface AbuseLimits {
  perMinute: number;
  aiPerMinute: number;
  maxConcurrentAi: number;
}

/** Routes that call an AI provider (each is slow and holds a connection to the provider). */
const AI_ROUTES = new Set(['/api/review', '/api/investigate', '/api/provider/check']);
const WINDOW_MS = 60_000;
/** Bounds memory under an address-spoofing flood; windows reset on overflow. */
const MAX_TRACKED_CLIENTS = 50_000;

const isAiRoute = (request: FastifyRequest) =>
  request.method === 'POST' && AI_ROUTES.has(request.url.split('?')[0] ?? '');

export function registerAbuseLimits(
  app: FastifyInstance,
  limits: AbuseLimits,
  now: () => number = Date.now,
): void {
  let windowStart = now();
  let all = new Map<string, number>();
  let ai = new Map<string, number>();
  let inFlight = 0;

  const count = (counts: Map<string, number>, ip: string) => {
    const next = (counts.get(ip) ?? 0) + 1;
    counts.set(ip, next);
    return next;
  };

  app.addHook('onRequest', (request, reply, done) => {
    const time = now();
    if (time - windowStart >= WINDOW_MS || all.size > MAX_TRACKED_CLIENTS) {
      windowStart = time;
      all = new Map();
      ai = new Map();
    }
    const retryAfter = String(Math.max(1, Math.ceil((windowStart + WINDOW_MS - time) / 1000)));
    const tooMany = (message: string) => {
      reply.header('Retry-After', retryAfter);
      done(new ApiError(429, 'TOO_MANY_REQUESTS', message, { retryable: true }));
    };

    if (count(all, request.ip) > limits.perMinute) {
      tooMany('Too many requests from your network. Wait a minute and try again.');
      return;
    }
    if (!isAiRoute(request)) {
      done();
      return;
    }
    if (count(ai, request.ip) > limits.aiPerMinute) {
      tooMany('Too many AI requests from your network. Wait a minute and try again.');
      return;
    }
    if (inFlight >= limits.maxConcurrentAi) {
      reply.header('Retry-After', '10');
      done(
        new ApiError(
          503,
          'SERVER_BUSY',
          'The server is busy with other reviews. Try again shortly.',
          {
            retryable: true,
          },
        ),
      );
      return;
    }
    inFlight += 1;
    // `close` fires once the response ends or the client goes away, so the slot is always freed.
    let released = false;
    reply.raw.once('close', () => {
      if (released) return;
      released = true;
      inFlight -= 1;
    });
    done();
  });
}
