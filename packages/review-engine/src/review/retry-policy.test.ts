import { reviewResultSchema } from '@ai-code-reviewer/shared';
import { describe, expect, it, vi } from 'vitest';
import { ProviderError } from '../ai/provider.js';
import type { ProviderErrorDetails, ProviderErrorKind } from '../ai/provider.js';
import {
  MAX_PROVIDER_CALLS,
  RETRY_MAX_DELAY_MS,
  isTransientProviderError,
  retryDelayMs,
} from '../ai/retry-policy.js';
import { fakeProvider, modelFinding, untilAborted } from '../test/fake-provider.js';
import { reviewChange } from './review-change.js';
import { ReviewError } from './review-error.js';
import type { RetryEvent } from './structured-call.js';

/** Automatic retry policy (ADR-019, approved 2026-12-08). */

const INPUT = {
  original: 'export const rate = 0.2;\nexport const tax = (n) => n * rate;\n',
  modified: 'export const rate = 2;\nexport const tax = (n) => n * rate;\n',
  fileName: 'src/tax.js',
};
const ANSWER = {
  overallAssessment: 'Raises the tax rate tenfold.',
  majorRisk: null,
  findings: [
    modelFinding({
      location: { side: 'modified', startLine: 1, endLine: 1 },
      evidence: 'export const rate = 2;',
    }),
  ],
};
const fail = (kind: ProviderErrorKind, details: ProviderErrorDetails) =>
  Promise.reject(new ProviderError(kind, 'provider detail', { details }));

async function reviewError(promise: Promise<unknown>) {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ReviewError);
  return error as ReviewError;
}

describe('which failures are retried', () => {
  it.each([
    ['rate_limited', { status: 429 }],
    ['unavailable', { status: 500 }],
    ['unavailable', { status: 502 }],
    ['unavailable', { status: 503 }],
    ['unavailable', { networkTimeout: true }],
  ] as const)('%s %j is transient', (kind, details) => {
    expect(isTransientProviderError(new ProviderError(kind, 'x', { details }))).toBe(true);
  });

  it.each([
    ['auth', { status: 401 }],
    ['auth', { status: 403 }],
    ['auth', { status: 400 }], // invalid API key
    ['bad_request', { status: 400 }], // malformed request
    ['bad_request', { status: 404 }], // unknown model
    ['unavailable', { status: 504 }], // not in the approved list
    ['unavailable', { status: 529 }],
    ['unavailable', { networkTimeout: false }], // connection refused, DNS, reset
    ['unavailable', {}],
    ['refused', {}],
    ['truncated', {}],
    ['invalid_output', {}],
    ['aborted', { networkTimeout: true }],
  ] as const)('%s %j is not', (kind, details) => {
    expect(isTransientProviderError(new ProviderError(kind, 'x', { details }))).toBe(false);
  });

  it('never treats unexpected errors as transient', () => {
    expect(isTransientProviderError(new TypeError('adapter bug'))).toBe(false);
    expect(isTransientProviderError({ details: { status: 503 } })).toBe(false);
  });
});

describe('backoff', () => {
  it('is exponential and bounded', () => {
    expect(retryDelayMs(1)).toBe(1_000);
    expect(retryDelayMs(2)).toBe(2_000);
    expect(retryDelayMs(3)).toBe(4_000);
    expect(retryDelayMs(10)).toBe(RETRY_MAX_DELAY_MS);
    expect(retryDelayMs(1, 0)).toBe(0);
  });
});

describe('reviews with a transient failure', () => {
  it.each([
    ['rate_limited', { status: 429 }, 'HTTP 429'],
    ['unavailable', { status: 503 }, 'HTTP 503'],
    ['unavailable', { networkTimeout: true }, 'a network timeout'],
  ] as const)(
    'retry %s %j once, then report the retry in the result',
    async (kind, details, said) => {
      const events: RetryEvent[] = [];
      const { provider, requests } = fakeProvider((_, call) =>
        call === 1 ? fail(kind, details) : Promise.resolve(ANSWER),
      );
      const result = await reviewChange(INPUT, {
        provider,
        retryBaseDelayMs: 0,
        onRetry: (event) => events.push(event),
      });

      expect(requests).toHaveLength(2);
      expect(result.findings).toHaveLength(1);
      expect(result.metadata.providerCalls).toBe(2);
      expect(result.metadata.limitations.at(-1)).toBe(
        `The AI provider was briefly unavailable (${said}), so the server retried once automatically; this answer came from the second attempt.`,
      );
      expect(events).toEqual([
        { reason: 'transient', status: 'status' in details ? details.status : null, delayMs: 0 },
      ]);
      expect(reviewResultSchema.safeParse(result).success).toBe(true);
    },
  );

  it('makes one call and says nothing about retries when the first call succeeds', async () => {
    const { provider, requests } = fakeProvider(() => Promise.resolve(ANSWER));
    const result = await reviewChange(INPUT, { provider, retryBaseDelayMs: 0 });
    expect(requests).toHaveLength(1);
    expect(result.metadata.providerCalls).toBe(1);
    expect(result.metadata.limitations.join(' ')).not.toMatch(/retried|asked once more/);
  });

  it('gives up after one retry and says so', async () => {
    const { provider, requests } = fakeProvider(() => fail('unavailable', { status: 503 }));
    const error = await reviewError(reviewChange(INPUT, { provider, retryBaseDelayMs: 0 }));
    expect(requests).toHaveLength(MAX_PROVIDER_CALLS);
    expect(error.code).toBe('PROVIDER_UNAVAILABLE');
    expect(error.retryable).toBe(true);
    expect(error.message).toBe(
      'The AI provider is temporarily unavailable. Try again shortly. The server already retried once automatically.',
    );
  });

  it('reports the second failure when the retry fails differently', async () => {
    const { provider, requests } = fakeProvider((_, call) =>
      call === 1 ? fail('unavailable', { status: 503 }) : fail('rate_limited', { status: 429 }),
    );
    const error = await reviewError(reviewChange(INPUT, { provider, retryBaseDelayMs: 0 }));
    expect(requests).toHaveLength(2);
    expect(error.code).toBe('RATE_LIMITED');
  });

  it('waits for the backoff before retrying', async () => {
    vi.useFakeTimers();
    try {
      const { provider, requests } = fakeProvider((_, call) =>
        call === 1 ? fail('unavailable', { status: 503 }) : Promise.resolve(ANSWER),
      );
      const pending = reviewChange(INPUT, { provider, retryBaseDelayMs: 1_000 });
      await vi.advanceTimersByTimeAsync(999);
      expect(requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toMatchObject({ status: 'completed' });
      expect(requests).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not retry when the backoff would not fit in the time budget', async () => {
    const { provider, requests } = fakeProvider(() => fail('unavailable', { status: 503 }));
    const error = await reviewError(
      reviewChange(INPUT, { provider, timeoutMs: 500, retryBaseDelayMs: 1_000 }),
    );
    expect(requests).toHaveLength(1);
    expect(error.message).not.toMatch(/retried/);
  });

  it('stops without a second call when cancelled during the backoff', async () => {
    const controller = new AbortController();
    const { provider, requests } = fakeProvider(() => {
      setTimeout(() => {
        controller.abort();
      }, 5);
      return fail('unavailable', { status: 503 });
    });
    const error = await reviewError(
      reviewChange(INPUT, { provider, signal: controller.signal, retryBaseDelayMs: 1_000 }),
    );
    expect(error.code).toBe('ABORTED');
    expect(requests).toHaveLength(1);
  });

  it('stops with TIMEOUT when the budget runs out during the retry', async () => {
    const { provider, requests } = fakeProvider((request, call) =>
      call === 1 ? fail('unavailable', { status: 503 }) : untilAborted(request),
    );
    const error = await reviewError(
      reviewChange(INPUT, { provider, timeoutMs: 50, retryBaseDelayMs: 0 }),
    );
    expect(error.code).toBe('TIMEOUT');
    expect(requests).toHaveLength(2);
  });
});

describe('permanent failures are never retried', () => {
  it.each([
    ['auth', { status: 401 }, 'PROVIDER_AUTH_FAILED'],
    ['auth', { status: 400 }, 'PROVIDER_AUTH_FAILED'],
    ['bad_request', { status: 400 }, 'PROVIDER_REQUEST_REJECTED'],
    ['bad_request', { status: 404 }, 'PROVIDER_REQUEST_REJECTED'],
    ['unavailable', { status: 504 }, 'PROVIDER_UNAVAILABLE'],
    ['unavailable', { networkTimeout: false }, 'PROVIDER_UNAVAILABLE'],
    ['refused', {}, 'MODEL_REFUSED'],
    ['truncated', {}, 'OUTPUT_TRUNCATED'],
  ] as const)('%s %j → %s after one call', async (kind, details, code) => {
    const onRetry = vi.fn();
    const { provider, requests } = fakeProvider(() => fail(kind, details));
    const error = await reviewError(
      reviewChange(INPUT, { provider, retryBaseDelayMs: 0, onRetry }),
    );
    expect(error.code).toBe(code);
    expect(error.message).not.toMatch(/retried/);
    expect(requests).toHaveLength(1);
    expect(onRetry).not.toHaveBeenCalled();
  });
});

describe('one shared bound of two provider calls', () => {
  it('does not add an invalid-output retry after a transient retry', async () => {
    const { provider, requests } = fakeProvider((_, call) =>
      call === 1 ? fail('unavailable', { status: 503 }) : Promise.resolve({ findings: 'nope' }),
    );
    const error = await reviewError(reviewChange(INPUT, { provider, retryBaseDelayMs: 0 }));
    expect(error.code).toBe('INVALID_MODEL_OUTPUT');
    expect(requests).toHaveLength(2);
  });

  it('does not add a transient retry after an invalid-output retry', async () => {
    const { provider, requests } = fakeProvider((_, call) =>
      call === 1 ? Promise.resolve({ findings: 'nope' }) : fail('unavailable', { status: 503 }),
    );
    const error = await reviewError(reviewChange(INPUT, { provider, retryBaseDelayMs: 0 }));
    expect(error.code).toBe('PROVIDER_UNAVAILABLE');
    expect(error.message).not.toMatch(/retried/);
    expect(requests).toHaveLength(2);
  });

  it('reports an invalid-output retry in the result', async () => {
    const { provider } = fakeProvider((_, call) =>
      Promise.resolve(call === 1 ? { findings: 'nope' } : ANSWER),
    );
    const result = await reviewChange(INPUT, { provider, retryBaseDelayMs: 0 });
    expect(result.metadata.providerCalls).toBe(2);
    expect(result.metadata.limitations.at(-1)).toMatch(/asked once more/);
  });

  it('never allows more than two calls, whatever is asked for', async () => {
    const { provider, requests } = fakeProvider(() => fail('unavailable', { status: 503 }));
    await reviewError(reviewChange(INPUT, { provider, retryBaseDelayMs: 0, maxAttempts: 10 }));
    expect(requests).toHaveLength(2);
  });

  it('makes exactly one call when automatic retries are off (evaluation runs)', async () => {
    const transient = fakeProvider(() => fail('unavailable', { status: 503 }));
    const error = await reviewError(
      reviewChange(INPUT, { provider: transient.provider, retryBaseDelayMs: 0, maxAttempts: 1 }),
    );
    expect(error.message).not.toMatch(/retried/);
    expect(transient.requests).toHaveLength(1);

    const invalid = fakeProvider(() => Promise.resolve({ findings: 'nope' }));
    await reviewError(
      reviewChange(INPUT, { provider: invalid.provider, retryBaseDelayMs: 0, maxAttempts: 1 }),
    );
    expect(invalid.requests).toHaveLength(1);
  });

  it('makes no call at all for unchanged input', async () => {
    const { provider, requests } = fakeProvider(() => Promise.resolve(ANSWER));
    const result = await reviewChange(
      { ...INPUT, modified: INPUT.original },
      { provider, retryBaseDelayMs: 0 },
    );
    expect(requests).toHaveLength(0);
    expect(result.metadata.providerCalls).toBe(0);
  });
});
