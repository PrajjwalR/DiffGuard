import { ProviderError } from '../ai/provider.js';
import type { AiProvider } from '../ai/provider.js';
import {
  MAX_PROVIDER_CALLS,
  RETRY_BASE_DELAY_MS,
  isTransientProviderError,
  retryDelayMs,
} from '../ai/retry-policy.js';
import { ReviewError } from './review-error.js';
import type { ReviewErrorCode } from './review-error.js';

/** Why the engine called the provider a second time. */
export type RetryReason = 'transient' | 'invalid_output';

export interface RetryEvent {
  reason: RetryReason;
  /** HTTP status of the failed call, when the provider answered. */
  status: number | null;
  delayMs: number;
}

/**
 * One structured AI call with the project's failure policy (ADR-019): a total
 * time budget, cancellation, and at most MAX_PROVIDER_CALLS provider calls in
 * all. The second call happens only after a transient provider failure (429,
 * 500, 502, 503, network timeout; after a short backoff) or unreadable output.
 * Provider failures are mapped to `ReviewError`. Used by reviews and
 * investigations.
 */
export interface StructuredCallOptions {
  provider: AiProvider;
  signal?: AbortSignal | undefined;
  /** Total time budget across all attempts. */
  timeoutMs: number;
  /** Provider calls allowed in total (1 = no automatic retry). Capped at MAX_PROVIDER_CALLS. */
  maxAttempts?: number | undefined;
  /** Backoff base before a transient retry. Tests pass 0. */
  retryBaseDelayMs?: number | undefined;
  /** Told before each retry, so the server can log it (no content). */
  onRetry?: ((event: RetryEvent) => void) | undefined;
}

export interface StructuredCallResult<T> {
  value: T;
  model: string;
  /** Provider calls made, including a retry. */
  providerCalls: number;
  /** Why a second call was made, or null. */
  retried: RetryEvent | null;
}

export const DEFAULT_MAX_ATTEMPTS = MAX_PROVIDER_CALLS;

const PROVIDER_ERROR_TO_REVIEW: Readonly<
  Record<Exclude<ProviderError['kind'], 'aborted'>, [ReviewErrorCode, string]>
> = {
  auth: [
    'PROVIDER_AUTH_FAILED',
    'The AI provider rejected the server credentials. Check the API key configured on the server.',
  ],
  quota: [
    'PROVIDER_QUOTA_EXCEEDED',
    'The AI provider account has no credit or quota left. Add credit with the provider and try again.',
  ],
  rate_limited: [
    'RATE_LIMITED',
    'The AI provider is rate limiting requests. Wait a moment and try again.',
  ],
  unavailable: [
    'PROVIDER_UNAVAILABLE',
    'The AI provider is temporarily unavailable. Try again shortly.',
  ],
  refused: ['MODEL_REFUSED', 'The AI model declined to review this code.'],
  truncated: [
    'OUTPUT_TRUNCATED',
    'The AI response was cut off before it finished. Try a smaller change, or raise the output token limit on the server.',
  ],
  bad_request: [
    'PROVIDER_REQUEST_REJECTED',
    'The AI provider rejected the review request. Check the configured model and provider settings.',
  ],
  invalid_output: [
    'INVALID_MODEL_OUTPUT',
    'The AI returned a response that did not match the review format. Try again.',
  ],
};

/** Waits, unless the signal aborts first. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason as Error);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(signal.reason as Error);
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** User-facing note on a retry, for the result's limitations. */
export function retryLimitation(retried: RetryEvent | null): string | null {
  if (!retried) return null;
  if (retried.reason === 'transient') {
    const status = retried.status === null ? 'a network timeout' : `HTTP ${retried.status}`;
    return `The AI provider was briefly unavailable (${status}), so the server retried once automatically; this answer came from the second attempt.`;
  }
  return 'The first AI answer did not match the expected format, so the server asked once more; this answer came from the second attempt.';
}

const AFTER_RETRY = ' The server already retried once automatically.';

function toReviewError(
  error: unknown,
  signals: { timeout: AbortSignal; caller: AbortSignal | undefined },
  retriedTransient: boolean,
): unknown {
  // Our own signals decide timeout vs. cancellation, whatever the adapter reported.
  if (signals.timeout.aborted) {
    return new ReviewError(
      'TIMEOUT',
      'The AI review took too long and was stopped. Try again, or review a smaller change.',
      { cause: error },
    );
  }
  if (signals.caller?.aborted) {
    return new ReviewError('ABORTED', 'The review was cancelled.', { cause: error });
  }
  if (error instanceof ProviderError) {
    if (error.kind === 'aborted') {
      return new ReviewError('ABORTED', 'The review was cancelled.', { cause: error });
    }
    const [code, message] = PROVIDER_ERROR_TO_REVIEW[error.kind];
    return new ReviewError(code, retriedTransient ? message + AFTER_RETRY : message, {
      cause: error,
    });
  }
  return error; // Unexpected: surfaces as an internal error.
}

/**
 * Calls the provider until `parse` accepts the output or the calls run out.
 * Throws `ReviewError` for every expected failure.
 */
export async function callStructured<T>(
  request: { system: string; userMessage: string; jsonSchema: Record<string, unknown> },
  parse: (output: unknown) => T | null,
  options: StructuredCallOptions,
): Promise<StructuredCallResult<T>> {
  const startedAt = Date.now();
  const timeoutSignal = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([timeoutSignal, options.signal]) : timeoutSignal;
  const maxCalls = Math.min(
    MAX_PROVIDER_CALLS,
    Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS),
  );
  const signals = { timeout: timeoutSignal, caller: options.signal };
  let retried: RetryEvent | null = null;

  for (let call = 1; ; call++) {
    let output: unknown;
    let model: string;
    try {
      ({ output, model } = await options.provider.generateStructured({ ...request, signal }));
    } catch (error) {
      const canRetry = call < maxCalls && !signal.aborted;
      if (canRetry && isTransientProviderError(error)) {
        const delayMs = retryDelayMs(call, options.retryBaseDelayMs ?? RETRY_BASE_DELAY_MS);
        // Only when the retry still fits in the time budget.
        if (Date.now() - startedAt + delayMs < options.timeoutMs) {
          retried = {
            reason: 'transient',
            status: error instanceof ProviderError ? (error.details.status ?? null) : null,
            delayMs,
          };
          options.onRetry?.(retried);
          try {
            await sleep(delayMs, signal);
          } catch (abort) {
            throw toReviewError(abort, signals, false);
          }
          continue;
        }
      }
      const mapped = toReviewError(error, signals, retried?.reason === 'transient');
      // Unreadable output is worth one more call, within the same bound.
      if (canRetry && mapped instanceof ReviewError && mapped.code === 'INVALID_MODEL_OUTPUT') {
        retried = { reason: 'invalid_output', status: null, delayMs: 0 };
        options.onRetry?.(retried);
        continue;
      }
      throw mapped;
    }
    const value = parse(output);
    if (value !== null) return { value, model, providerCalls: call, retried };
    if (call >= maxCalls) break;
    retried = { reason: 'invalid_output', status: null, delayMs: 0 };
    options.onRetry?.(retried);
  }
  throw new ReviewError(
    'INVALID_MODEL_OUTPUT',
    'The AI returned a response that did not match the review format. Try again.',
  );
}
