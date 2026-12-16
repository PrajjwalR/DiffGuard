import { reviewResultSchema } from '@ai-code-reviewer/shared';
import { describe, expect, it } from 'vitest';
import { ProviderError } from '../ai/provider.js';
import { fakeProvider, modelFinding, untilAborted } from '../test/fake-provider.js';
import { reviewChange } from './review-change.js';
import { ReviewError } from './review-error.js';

const ORIGINAL = `export function applyDiscount(cart, code) {
  const discount = DISCOUNTS[code];
  if (!discount) throw new Error('Unknown discount code');
  return cart.total * (1 - discount);
}
`;
const MODIFIED = `export function applyDiscount(cart, code) {
  const discount = DISCOUNTS[code] ?? 0;
  return cart.total * (1 - discount);
}
`;
const INPUT = { original: ORIGINAL, modified: MODIFIED, fileName: 'src/cart.js' };

const output = (findings: unknown[] = [], extra: Record<string, unknown> = {}) => ({
  overallAssessment: 'Removes validation of discount codes.',
  majorRisk: findings.length ? 'Invalid codes are silently accepted.' : null,
  findings,
  ...extra,
});

async function expectReviewError(promise: Promise<unknown>, code: string) {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ReviewError);
  expect(error).toMatchObject({ code });
  return error as ReviewError;
}

describe('reviewChange', () => {
  it('returns a validated completed review with ids, counts, and metadata', async () => {
    const { provider } = fakeProvider(() => Promise.resolve(output([modelFinding()])));
    const result = await reviewChange(INPUT, { provider });

    expect(() => reviewResultSchema.parse(result)).not.toThrow();
    expect(result.status).toBe('completed');
    expect(result.summary).toMatchObject({
      totalFindings: 1,
      majorRisk: 'Invalid codes are silently accepted.',
      bySeverity: { critical: 0, high: 0, medium: 1, low: 0, info: 0 },
    });
    expect(result.findings[0]).toMatchObject({
      id: 'F1',
      fileName: 'src/cart.js',
      location: { precision: 'exact', side: 'modified', startLine: 2, endLine: 2 },
      evidenceVerified: true,
    });
    expect(result.metadata).toMatchObject({
      language: 'javascript',
      scope: 'diff_only',
      analysisComplete: true,
      provider: 'fake',
      model: 'fake-model',
      promptVersion: 'review-v2',
    });
  });

  it('returns a legitimate clean review when the model reports no findings', async () => {
    const { provider } = fakeProvider(() => Promise.resolve(output([])));
    const result = await reviewChange(INPUT, { provider });

    expect(result.status).toBe('completed');
    expect(result.findings).toEqual([]);
    expect(result.summary.totalFindings).toBe(0);
    expect(result.metadata.limitations.join(' ')).toMatch(/does not guarantee/);
  });

  it('skips the provider entirely when nothing changed', async () => {
    const { provider, requests } = fakeProvider(() => Promise.resolve(output()));
    const result = await reviewChange({ original: 'a\n', modified: 'a\r\n' }, { provider });

    expect(requests).toHaveLength(0);
    expect(result).toMatchObject({
      status: 'no_changes',
      metadata: { provider: null, model: null },
    });
    expect(() => reviewResultSchema.parse(result)).not.toThrow();
  });

  it('sends the versioned prompt, numbered code, and the output JSON schema', async () => {
    const { provider, requests } = fakeProvider(() => Promise.resolve(output()));
    await reviewChange(INPUT, { provider });

    const [request] = requests;
    expect(request?.system).toMatch(/skeptical reviewer/);
    expect(request?.userMessage).toContain('File: src/cart.js');
    expect(request?.userMessage).toContain('2 |   const discount = DISCOUNTS[code] ?? 0;');
    expect(request?.jsonSchema).toMatchObject({ type: 'object', additionalProperties: false });
  });

  it('retries once when the output does not match the schema, then succeeds', async () => {
    const { provider, requests } = fakeProvider((_, call) =>
      Promise.resolve(call === 1 ? { findings: 'nope' } : output([modelFinding()])),
    );
    const result = await reviewChange(INPUT, { provider });

    expect(requests).toHaveLength(2);
    expect(result.findings).toHaveLength(1);
  });

  it('fails with INVALID_MODEL_OUTPUT after the retry budget is spent', async () => {
    const { provider, requests } = fakeProvider(() => Promise.resolve({ unexpected: true }));
    await expectReviewError(reviewChange(INPUT, { provider }), 'INVALID_MODEL_OUTPUT');
    expect(requests).toHaveLength(2);
  });

  it('retries when the provider cannot parse the output as JSON', async () => {
    const { provider, requests } = fakeProvider((_, call) =>
      call === 1
        ? Promise.reject(new ProviderError('invalid_output', 'not json'))
        : Promise.resolve(output()),
    );
    await expect(reviewChange(INPUT, { provider })).resolves.toMatchObject({ status: 'completed' });
    expect(requests).toHaveLength(2);
  });

  it.each([
    ['auth', 'PROVIDER_AUTH_FAILED', false],
    ['quota', 'PROVIDER_QUOTA_EXCEEDED', false],
    ['rate_limited', 'RATE_LIMITED', true],
    ['unavailable', 'PROVIDER_UNAVAILABLE', true],
    ['refused', 'MODEL_REFUSED', false],
    ['truncated', 'OUTPUT_TRUNCATED', false],
    ['bad_request', 'PROVIDER_REQUEST_REJECTED', false],
  ] as const)('maps provider %s errors to %s without retrying', async (kind, code, retryable) => {
    const { provider, requests } = fakeProvider(() =>
      Promise.reject(new ProviderError(kind, 'provider detail sk-secret-key')),
    );
    const error = await expectReviewError(reviewChange(INPUT, { provider }), code);

    expect(error.retryable).toBe(retryable);
    expect(error.message).not.toContain('sk-secret-key');
    expect(requests).toHaveLength(1);
  });

  it('stops with TIMEOUT when the provider exceeds the time budget', async () => {
    const { provider } = fakeProvider(untilAborted);
    const error = await expectReviewError(
      reviewChange(INPUT, { provider, timeoutMs: 20 }),
      'TIMEOUT',
    );
    expect(error.retryable).toBe(true);
  });

  it('stops with ABORTED when the caller cancels', async () => {
    const controller = new AbortController();
    const { provider } = fakeProvider((request) => {
      setTimeout(() => {
        controller.abort();
      }, 5);
      return untilAborted(request);
    });
    await expectReviewError(
      reviewChange(INPUT, { provider, signal: controller.signal }),
      'ABORTED',
    );
  });

  it('fails with PROVIDER_NOT_CONFIGURED only when a provider call is needed', async () => {
    await expectReviewError(reviewChange(INPUT, { provider: null }), 'PROVIDER_NOT_CONFIGURED');
    await expect(
      reviewChange({ original: 'same\n', modified: 'same\n' }, { provider: null }),
    ).resolves.toMatchObject({ status: 'no_changes' });
  });

  it('keeps the Phase 2 limitation wording when findings are discarded without context', async () => {
    const { provider } = fakeProvider(() =>
      Promise.resolve(output([modelFinding(), { title: 'malformed' }])),
    );
    const result = await reviewChange(INPUT, { provider });
    expect(result.metadata.scope).toBe('diff_only');
    expect(result.metadata.limitations).toContain(
      '1 finding(s) returned by the AI were discarded because they were malformed or duplicated another finding.',
    );
  });

  it('lets unexpected adapter errors propagate unchanged', async () => {
    const bug = new TypeError('adapter bug');
    const { provider } = fakeProvider(() => Promise.reject(bug));
    await expect(reviewChange(INPUT, { provider })).rejects.toBe(bug);
  });
});
