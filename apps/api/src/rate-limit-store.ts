import { createHash } from 'node:crypto';

/**
 * Counters for fixed-window rate limits (ADR-061). In memory they hold per
 * instance only; serverless platforms run many short-lived instances, so a
 * shared store makes per-user limits hold across all of them.
 */
export interface RateLimitStore {
  readonly kind: 'memory' | 'upstash';
  /** Adds one hit to `key` and returns the count in the current window. */
  hit(key: string, windowMs: number): Promise<number>;
}

/** Bounds memory under a flood of distinct keys. */
const MAX_MEMORY_KEYS = 50_000;

export function createMemoryStore(now: () => number = Date.now): RateLimitStore {
  const counts = new Map<string, { count: number; expiresAt: number }>();
  return {
    kind: 'memory',
    hit(key, windowMs) {
      const time = now();
      let entry = counts.get(key);
      if (!entry || entry.expiresAt <= time) {
        if (counts.size >= MAX_MEMORY_KEYS) {
          for (const [name, value] of counts) if (value.expiresAt <= time) counts.delete(name);
          // Still full of live windows (a flood of distinct keys): start over, as before ADR-061.
          if (counts.size >= MAX_MEMORY_KEYS) counts.clear();
        }
        entry = { count: 0, expiresAt: time + windowMs };
        counts.set(key, entry);
      }
      entry.count += 1;
      return Promise.resolve(entry.count);
    },
  };
}

/**
 * Upstash Redis over its REST API (free tier available; the operator creates
 * the database). One pipeline per hit: `INCR` then `PEXPIRE`. Plain `fetch`,
 * no SDK. Keys hold a hash of the user ID, never the ID or an email.
 */
export function createUpstashStore(options: {
  url: string;
  token: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): RateLimitStore {
  const send = options.fetch ?? fetch;
  const endpoint = `${options.url.replace(/\/+$/, '')}/pipeline`;
  return {
    kind: 'upstash',
    async hit(key, windowMs) {
      const response = await send(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${options.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify([
          ['INCR', key],
          ['PEXPIRE', key, String(windowMs)],
        ]),
        signal: AbortSignal.timeout(options.timeoutMs ?? 1500),
      });
      if (!response.ok) throw new Error(`Rate-limit store answered ${response.status}`);
      const body = (await response.json()) as { result?: unknown; error?: unknown }[];
      const count = body[0]?.result;
      if (typeof count !== 'number') throw new Error('Rate-limit store returned no count');
      return count;
    },
  };
}

/**
 * Uses `primary`, and the in-memory store whenever `primary` fails, so an
 * outage of the shared store weakens limits to per-instance instead of
 * blocking every user. Each failure is reported once per minute at most.
 */
export function withMemoryFallback(
  primary: RateLimitStore,
  onError: (error: unknown) => void,
  now: () => number = Date.now,
): RateLimitStore {
  const fallback = createMemoryStore(now);
  let lastReport = -Infinity;
  return {
    kind: primary.kind,
    async hit(key, windowMs) {
      try {
        return await primary.hit(key, windowMs);
      } catch (error) {
        if (now() - lastReport > 60_000) {
          lastReport = now();
          onError(error);
        }
        return fallback.hit(key, windowMs);
      }
    },
  };
}

/** A pseudonymous key part: the same user maps to the same value, but it cannot be read back. */
export function hashedId(value: string): string {
  return createHash('sha256').update(value).digest('base64url').slice(0, 22);
}
