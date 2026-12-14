import { ProviderError } from '@ai-code-reviewer/review-engine';

/**
 * Plain-`fetch` helpers shared by the adapters that talk to a provider's REST
 * API directly (Gemini, the OpenAI-compatible providers). Nothing here logs:
 * requests carry user code and the user's key.
 */

/** undici error codes for a connection that timed out before an answer. */
const TIMEOUT_CODES = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ETIMEDOUT',
]);

export function isNetworkTimeout(error: unknown): boolean {
  for (let current = error, depth = 0; current && depth < 4; depth++) {
    if (current instanceof Error && current.name === 'TimeoutError') return true;
    const code =
      typeof current === 'object' && 'code' in current && typeof current.code === 'string'
        ? current.code
        : undefined;
    if (code && TIMEOUT_CODES.has(code)) return true;
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}

/**
 * Sends one request and reads the whole body. Network failures become
 * `ProviderError`s (`aborted` when the caller's signal fired); HTTP errors are
 * returned for the adapter to map, because each provider words them differently.
 */
export async function sendRequest(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  providerLabel: string,
): Promise<{ status: number; ok: boolean; body: string }> {
  try {
    const response = await fetchImpl(url, init);
    return { status: response.status, ok: response.ok, body: await response.text() };
  } catch (error) {
    if (init.signal?.aborted) {
      throw new ProviderError('aborted', 'Request aborted', { cause: error });
    }
    throw new ProviderError('unavailable', `Could not connect to the ${providerLabel} API`, {
      cause: error,
      details: { networkTimeout: isNetworkTimeout(error) },
    });
  }
}

/** Parses a provider's JSON body; an unreadable body means the service misbehaved. */
export function parseBody<T>(body: string, providerLabel: string): T {
  try {
    return JSON.parse(body) as T;
  } catch (error) {
    throw new ProviderError('unavailable', `${providerLabel} API returned an unreadable response`, {
      cause: error,
    });
  }
}
