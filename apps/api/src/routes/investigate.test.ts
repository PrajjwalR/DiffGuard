import { apiErrorResponseSchema, investigationResultSchema } from '@ai-code-reviewer/shared';
import { ProviderError } from '@ai-code-reviewer/review-engine';
import type { AiProvider, StructuredGenerationRequest } from '@ai-code-reviewer/review-engine';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';

const ORIGINAL = 'function total(items) {\n  return items.reduce((s, i) => s + i.price, 0);\n}\n';
const MODIFIED = 'function total(items) {\n  return items.reduce((s, i) => s + i.price);\n}\n';

const FINDING = {
  id: 'F1',
  title: 'reduce without initial value fails on empty arrays',
  severity: 'high',
  category: 'edge_case',
  summary: 'Empty item lists now throw.',
  explanation: 'The initial value 0 was removed from reduce.',
  whyIncorrect: 'reduce on an empty array without an initial value throws.',
  trigger: 'total([])',
  impact: 'Checkout crashes for empty carts.',
  fileName: 'total.js',
  location: { precision: 'exact', side: 'modified', startLine: 2, endLine: 2 },
  evidence: 'return items.reduce((s, i) => s + i.price);',
  evidenceVerified: true,
  remediation: 'Restore the initial value 0.',
  confidence: 'high',
};

const BODY = {
  review: { original: ORIGINAL, modified: MODIFIED, fileName: 'total.js' },
  finding: FINDING,
};

function fake(respond: () => Promise<unknown>) {
  const requests: StructuredGenerationRequest[] = [];
  const provider: AiProvider = {
    name: 'fake',
    model: 'fake-model',
    async generateStructured(request) {
      requests.push(request);
      return { output: await respond(), model: 'fake-model' };
    },
  };
  return { provider, requests };
}

async function post(payload: unknown, provider: AiProvider | null) {
  const app = buildApp({ LOG_LEVEL: 'silent' }, { reviewProvider: provider });
  try {
    return await app.inject({
      method: 'POST',
      url: '/api/investigate',
      payload: payload as object,
    });
  } finally {
    await app.close();
  }
}

describe('POST /api/investigate', () => {
  it('returns a validated investigation', async () => {
    const { provider } = fake(() =>
      Promise.resolve({
        verdict: 'confirmed',
        summary: 'reduce has no initial value.',
        evidence: [
          {
            location: { file: 'total.js', side: 'modified', startLine: 2, endLine: 2 },
            quote: 'return items.reduce((s, i) => s + i.price);',
            supports: 'finding',
            explanation: 'No initial value.',
          },
        ],
        reasoning: [
          { claim: 'reduce is called without an initial value.', basis: 'shown', evidence: 1 },
        ],
        missingContext: [],
        requestedFiles: [],
      }),
    );
    const response = await post(BODY, provider);
    expect(response.statusCode).toBe(200);
    const result = investigationResultSchema.parse(response.json());
    expect(result).toMatchObject({ findingId: 'F1', verdict: 'confirmed' });
    expect(result.evidence[0]?.evidenceVerified).toBe(true);
  });

  it.each([
    ['a missing finding', { review: BODY.review }],
    ['a malformed finding id', { ...BODY, finding: { ...FINDING, id: 'X1' } }],
    ['an oversized finding', { ...BODY, finding: { ...FINDING, impact: 'x'.repeat(25_000) } }],
    ['an invalid review', { ...BODY, review: { ...BODY.review, original: 1 } }],
    ['an unknown field', { ...BODY, extra: true }],
  ])('rejects %s with 400 before any AI call', async (_, payload) => {
    const { provider, requests } = fake(() => Promise.resolve({}));
    const response = await post(payload, provider);
    expect(response.statusCode).toBe(400);
    expect(apiErrorResponseSchema.safeParse(response.json()).success).toBe(true);
    expect(requests).toHaveLength(0);
  });

  it('maps provider failures like a review, without leaking internals', async () => {
    const { provider } = fake(() =>
      Promise.reject(new ProviderError('rate_limited', 'upstream: key sk-ant-123')),
    );
    const response = await post(BODY, provider);
    expect(response.statusCode).toBe(429);
    expect(apiErrorResponseSchema.parse(response.json()).error).toMatchObject({
      code: 'RATE_LIMITED',
      retryable: true,
    });
    expect(response.body).not.toContain('sk-ant-123');
  });

  it('says AI review is not configured when there is no provider', async () => {
    const response = await post(BODY, null);
    expect(response.statusCode).toBe(503);
    expect(apiErrorResponseSchema.parse(response.json()).error.code).toBe(
      'AI_REVIEW_NOT_CONFIGURED',
    );
  });
});

describe('POST /api/investigate automatic retry (ADR-019)', () => {
  it('makes exactly one provider call with x-ai-auto-retry: off, and retries otherwise', async () => {
    const busy = () =>
      fake(() =>
        Promise.reject(new ProviderError('unavailable', 'busy', { details: { status: 503 } })),
      );
    for (const [headers, calls] of [
      [{ 'x-ai-auto-retry': 'off' }, 1],
      [{}, 2],
    ] as const) {
      const { provider, requests } = busy();
      const app = buildApp(
        { LOG_LEVEL: 'silent' },
        { reviewProvider: provider, retryBaseDelayMs: 0 },
      );
      try {
        const response = await app.inject({
          method: 'POST',
          url: '/api/investigate',
          payload: BODY,
          headers,
        });
        expect(response.statusCode).toBe(503);
        expect(requests).toHaveLength(calls);
      } finally {
        await app.close();
      }
    }
  });
});
