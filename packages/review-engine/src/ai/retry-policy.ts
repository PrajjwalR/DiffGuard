import { ProviderError } from './provider.js';

/**
 * Automatic retry policy for provider calls (ADR-019, owner-approved
 * 2026-12-08). One place decides what is retried, for every provider.
 */

/** Provider calls one review or investigation may make, all retries included. */
export const MAX_PROVIDER_CALLS = 2;

/** HTTP statuses that mean "try again shortly". Nothing else is retried. */
export const TRANSIENT_HTTP_STATUSES: ReadonlySet<number> = new Set([429, 500, 502, 503]);

/** Backoff before retry n (1-based): base · 2^(n−1), never above the cap. */
export const RETRY_BASE_DELAY_MS = 1_000;
export const RETRY_MAX_DELAY_MS = 4_000;

/**
 * Whether a failure is temporary: rate limited (429), a server error
 * (500, 502, 503), or a network timeout. Authentication, invalid requests,
 * refusals, truncation, cancellation, and every other failure are final.
 */
export function isTransientProviderError(error: unknown): boolean {
  if (!(error instanceof ProviderError)) return false;
  if (error.kind === 'aborted') return false;
  const { status, networkTimeout } = error.details;
  if (networkTimeout === true) return true;
  return status !== undefined && TRANSIENT_HTTP_STATUSES.has(status);
}

/** Bounded exponential backoff. */
export function retryDelayMs(retry: number, baseMs = RETRY_BASE_DELAY_MS): number {
  return Math.min(baseMs * 2 ** Math.max(0, retry - 1), RETRY_MAX_DELAY_MS);
}
