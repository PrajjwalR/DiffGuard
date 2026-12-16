import {
  apiErrorResponseSchema,
  REVIEW_LIMITS,
  reviewResultSchema,
} from '@ai-code-reviewer/shared';
import { ProviderError, ReviewError } from '@ai-code-reviewer/review-engine';
import type { AiProvider, StructuredGenerationRequest } from '@ai-code-reviewer/review-engine';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { toApiError } from './review.js';

const ORIGINAL = 'function total(items) {\n  return items.reduce((s, i) => s + i.price, 0);\n}\n';
const MODIFIED = 'function total(items) {\n  return items.reduce((s, i) => s + i.price);\n}\n';
const BODY = { original: ORIGINAL, modified: MODIFIED, fileName: 'total.js' };

const FINDING = {
  title: 'reduce without initial value fails on empty arrays',
  severity: 'high',
  category: 'edge_case',
  summary: 'Empty item lists now throw.',
  explanation: 'The initial value 0 was removed from reduce.',
  whyIncorrect: 'reduce on an empty array without an initial value throws a TypeError.',
  trigger: 'total([])',
  impact: 'Checkout crashes for empty carts.',
  location: { side: 'modified', startLine: 2, endLine: 2 },
  evidence: 'return items.reduce((s, i) => s + i.price);',
  remediation: 'Restore the initial value 0.',
  confidence: 'high',
};

function provider(
  respond: (request: StructuredGenerationRequest) => Promise<unknown>,
): AiProvider & { calls: number } {
  const fake = {
    name: 'fake',
    model: 'fake-model',
    calls: 0,
    async generateStructured(request: StructuredGenerationRequest) {
      fake.calls++;
      return { output: await respond(request), model: 'fake-model' };
    },
  };
  return fake;
}

const ok = (findings: unknown[]) => () =>
  Promise.resolve({ overallAssessment: 'Assessment.', majorRisk: null, findings });

async function review(
  reviewProvider: AiProvider | null,
  payload: unknown = BODY,
  timeoutMs?: number,
) {
  const app = buildApp(
    { LOG_LEVEL: 'silent' },
    { reviewProvider, ...(timeoutMs ? { reviewTimeoutMs: timeoutMs } : {}) },
  );
  try {
    return await app.inject({ method: 'POST', url: '/api/review', payload: payload as object });
  } finally {
    await app.close();
  }
}

function errorOf(response: { json: () => unknown }) {
  return apiErrorResponseSchema.parse(response.json()).error;
}

describe('POST /api/review', () => {
  it('returns a validated review with findings', async () => {
    const response = await review(provider(ok([FINDING])));

    expect(response.statusCode).toBe(200);
    const result = reviewResultSchema.parse(response.json());
    expect(result.status).toBe('completed');
    expect(result.findings[0]).toMatchObject({
      id: 'F1',
      severity: 'high',
      fileName: 'total.js',
      location: { precision: 'exact', side: 'modified', startLine: 2 },
      evidenceVerified: true,
    });
  });

  it('returns a clean review when there are no findings', async () => {
    const response = await review(provider(ok([])));
    expect(response.statusCode).toBe(200);
    expect(reviewResultSchema.parse(response.json())).toMatchObject({
      status: 'completed',
      findings: [],
      summary: { totalFindings: 0 },
    });
  });

  it('returns no_changes without calling the provider for an empty diff', async () => {
    const fake = provider(ok([]));
    const response = await review(fake, { original: 'same\n', modified: 'same\n' });
    expect(response.statusCode).toBe(200);
    expect(reviewResultSchema.parse(response.json()).status).toBe('no_changes');
    expect(fake.calls).toBe(0);
  });

  it('rejects invalid input before calling the provider', async () => {
    const fake = provider(ok([]));
    const response = await review(fake, { original: 'x' });
    expect(response.statusCode).toBe(400);
    expect(errorOf(response).code).toBe('VALIDATION_ERROR');
    expect(fake.calls).toBe(0);
  });

  it('enforces the review size limit before calling the provider', async () => {
    const fake = provider(ok([]));
    const response = await review(fake, {
      original: '',
      modified: 'x'.repeat(REVIEW_LIMITS.maxCharsPerVersion + 1),
    });
    expect(response.statusCode).toBe(400);
    expect(errorOf(response).message).toMatch(/AI review accepts at most/);
    expect(fake.calls).toBe(0);
  });

  it('still returns no_changes for identical input when no provider is configured', async () => {
    const response = await review(null, { original: 'same\n', modified: 'same\n' });
    expect(response.statusCode).toBe(200);
    expect(reviewResultSchema.parse(response.json()).status).toBe('no_changes');
  });

  it('reports a missing provider as 503 AI_REVIEW_NOT_CONFIGURED', async () => {
    const response = await review(null);
    expect(response.statusCode).toBe(503);
    expect(errorOf(response)).toMatchObject({ code: 'AI_REVIEW_NOT_CONFIGURED', retryable: false });
  });

  it.each([
    ['rate_limited', 429, 'RATE_LIMITED', true],
    ['unavailable', 503, 'PROVIDER_UNAVAILABLE', true],
    ['auth', 502, 'PROVIDER_AUTH_FAILED', false],
    ['quota', 502, 'PROVIDER_QUOTA_EXCEEDED', false],
    ['refused', 422, 'MODEL_REFUSED', false],
    ['truncated', 502, 'OUTPUT_TRUNCATED', false],
  ] as const)(
    'maps provider %s to HTTP %i %s without leaking provider details',
    async (kind, status, code, retryable) => {
      const response = await review(
        provider(() =>
          Promise.reject(new ProviderError(kind, 'upstream said: key sk-ant-123 bad')),
        ),
      );
      expect(response.statusCode).toBe(status);
      expect(errorOf(response)).toMatchObject({ code, retryable });
      expect(response.body).not.toContain('sk-ant-123');
      expect(response.body).not.toContain('upstream said');
    },
  );

  it('returns 504 TIMEOUT when the provider exceeds the time budget', async () => {
    const hanging = provider(
      (request) =>
        new Promise((_, reject) => {
          request.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    );
    const response = await review(hanging, BODY, 30);
    expect(response.statusCode).toBe(504);
    expect(errorOf(response)).toMatchObject({ code: 'TIMEOUT', retryable: true });
  });

  it('returns 502 INVALID_MODEL_OUTPUT after one retry on malformed output', async () => {
    const fake = provider(() => Promise.resolve({ wrong: 'shape' }));
    const response = await review(fake);
    expect(response.statusCode).toBe(502);
    expect(errorOf(response)).toMatchObject({ code: 'INVALID_MODEL_OUTPUT', retryable: true });
    expect(fake.calls).toBe(2);
  });

  it('masks unexpected errors as INTERNAL_ERROR', async () => {
    const response = await review(
      provider(() => Promise.reject(new TypeError('secret internals'))),
    );
    expect(response.statusCode).toBe(500);
    expect(errorOf(response).code).toBe('INTERNAL_ERROR');
    expect(response.body).not.toContain('secret internals');
  });
});

describe('automatic retry (ADR-019)', () => {
  const busyOnce = () => {
    let first = true;
    return provider(() => {
      if (!first) return ok([])();
      first = false;
      return Promise.reject(new ProviderError('unavailable', 'busy', { details: { status: 503 } }));
    });
  };

  async function send(reviewProvider: AiProvider, url: string, headers: Record<string, string>) {
    const app = buildApp({ LOG_LEVEL: 'silent' }, { reviewProvider, retryBaseDelayMs: 0 });
    try {
      return await app.inject({ method: 'POST', url, payload: BODY, headers });
    } finally {
      await app.close();
    }
  }

  it('retries a transient provider failure once and reports it', async () => {
    const fake = busyOnce();
    const response = await send(fake, '/api/review', {});
    expect(response.statusCode).toBe(200);
    const result = reviewResultSchema.parse(response.json());
    expect(fake.calls).toBe(2);
    expect(result.metadata.providerCalls).toBe(2);
    expect(result.metadata.limitations.join(' ')).toMatch(/retried once automatically/);
  });

  it.each(['/api/review'])(
    '%s makes exactly one provider call with x-ai-auto-retry: off',
    async (url) => {
      const fake = busyOnce();
      const response = await send(fake, url, { 'x-ai-auto-retry': 'off' });
      expect(response.statusCode).toBe(503);
      expect(fake.calls).toBe(1);
      expect(errorOf(response)).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', retryable: true });
      expect(errorOf(response).message).not.toMatch(/retried/);
    },
  );

  it('ignores other header values (they can never add calls)', async () => {
    const fake = provider(() =>
      Promise.reject(new ProviderError('unavailable', 'busy', { details: { status: 503 } })),
    );
    const response = await send(fake, '/api/review', { 'x-ai-auto-retry': 'many' });
    expect(fake.calls).toBe(2);
    expect(errorOf(response).message).toMatch(/already retried once automatically/);
  });
});

describe('secrets in the changed code (ADR-054)', () => {
  // Built at runtime so no credential-shaped literal lives in the repository.
  const TOKEN = ['gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');

  it('rejects a credential in either version before any provider call, without echoing it', async () => {
    for (const body of [
      { ...BODY, modified: `const t = "${TOKEN}";\n` },
      { ...BODY, original: `const t = "${TOKEN}";\n`, acknowledgeSecretWarning: true },
    ]) {
      const fake = provider(ok([]));
      const response = await review(fake, body);
      expect(response.statusCode).toBe(400);
      expect(errorOf(response).code).toBe('VALIDATION_ERROR');
      expect(response.body).not.toContain(TOKEN);
      expect(response.body).toContain('contains a GitHub token');
      expect(fake.calls).toBe(0);
    }
  });

  it('sends a possible secret only with the confirmation', async () => {
    const body = { ...BODY, modified: 'const password = "hunter2hunter2";\n' };
    const unconfirmed = provider(ok([]));
    expect((await review(unconfirmed, body)).statusCode).toBe(400);
    expect(unconfirmed.calls).toBe(0);
    const confirmed = provider(ok([]));
    const response = await review(confirmed, { ...body, acknowledgeSecretWarning: true });
    expect(response.statusCode).toBe(200);
    expect(confirmed.calls).toBe(1);
  });
});

describe('toApiError with user keys (ADR-057, ADR-063)', () => {
  it('tells the user an empty provider balance is theirs to fix, as 402', () => {
    const error = toApiError(new ReviewError('PROVIDER_QUOTA_EXCEEDED', 'server wording'), 'user');
    expect(error).toMatchObject({
      statusCode: 402,
      code: 'PROVIDER_QUOTA_EXCEEDED',
      retryable: false,
    });
    expect((error as Error).message).toMatch(/no credit or quota left/);
  });
});
