import { reviewResultSchema } from '@ai-code-reviewer/shared';
import { describe, expect, it } from 'vitest';
import { ProviderError } from '../ai/provider.js';
import { fakeProvider, modelFinding } from '../test/fake-provider.js';
import { reviewChange } from './review-change.js';
import { ReviewError } from './review-error.js';

const PRICING_ORIGINAL = `export function calculateDiscount(price: number, percent: number): number {
  return price * (1 - percent / 100);
}
`;
const PRICING_MODIFIED = `export function calculateDiscount(price: number, percent: number): number {
  return price * (percent / 100);
}
`;
const CART = `import { calculateDiscount } from './pricing';

export function checkoutTotal(price: number): number {
  const discounted = calculateDiscount(price, 20);
  return discounted + shippingFor(discounted);
}
`;
const PRICING_TEST = `import { calculateDiscount } from './pricing';
expect(calculateDiscount(100, 20)).toBe(80);
`;
const UNRELATED = `export const VERSION = '1.0';
`;

const INPUT = {
  original: PRICING_ORIGINAL,
  modified: PRICING_MODIFIED,
  fileName: 'src/pricing.ts',
  context: [
    { path: 'src/cart.ts', content: CART },
    { path: 'src/pricing.test.ts', content: PRICING_TEST },
    { path: 'src/version.ts', content: UNRELATED },
  ],
};

const location = (file: string, side: string, startLine: number | null, endLine = startLine) => ({
  file,
  side,
  startLine,
  endLine,
});

/** A context-aware model finding: the changed line, plus the caller it breaks. */
const crossFileFinding = (overrides: Record<string, unknown> = {}) =>
  modelFinding({
    title: 'Checkout charges the discount amount instead of the discounted price',
    severity: 'high',
    category: 'regression',
    location: location('src/pricing.ts', 'modified', 2),
    evidence: 'return price * (percent / 100);',
    related: [
      {
        location: location('src/cart.ts', 'context', 4),
        relationship: 'checkoutTotal relies on calculateDiscount returning the final price',
        evidence: 'const discounted = calculateDiscount(price, 20);',
      },
    ],
    ...overrides,
  });

const output = (findings: unknown[] = [], missingContext: unknown[] = []) => ({
  overallAssessment: 'The discount now returns the discount amount; checkout uses it as a price.',
  majorRisk: findings.length ? 'Customers are charged the wrong amount.' : null,
  missingContext,
  findings,
});

describe('reviewChange with context files', () => {
  it('sends the context-aware prompt with the related files and the context schema', async () => {
    const { provider, requests } = fakeProvider(() => Promise.resolve(output()));
    const result = await reviewChange(INPUT, { provider });

    const [request] = requests;
    expect(request?.system).toMatch(/related files the user chose to supply/);
    expect(request?.userMessage).toContain('<context_file path="src/cart.ts"');
    expect(request?.userMessage).toContain('<context_file path="src/pricing.test.ts"');
    // Unrelated files are listed as not shown, never sent.
    expect(request?.userMessage).not.toContain("VERSION = '1.0'");
    expect(request?.userMessage).toMatch(/Supplied but not shown.*src\/version\.ts/);
    expect(JSON.stringify(request?.jsonSchema)).toContain('missingContext');

    expect(result.metadata).toMatchObject({
      scope: 'with_context',
      promptVersion: 'review-context-v2',
      context: { totals: { suppliedFiles: 3, includedFiles: 2, excludedFiles: 1 } },
    });
    expect(() => reviewResultSchema.parse(result)).not.toThrow();
  });

  it('returns validated cross-file findings with related locations', async () => {
    const { provider } = fakeProvider(() => Promise.resolve(output([crossFileFinding()])));
    const result = await reviewChange(INPUT, { provider });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      id: 'F1',
      origin: 'cross_file',
      fileName: 'src/pricing.ts',
      location: { precision: 'exact', side: 'modified', startLine: 2, endLine: 2 },
      evidenceVerified: true,
      related: [
        {
          fileName: 'src/cart.ts',
          location: { precision: 'exact', side: 'context', startLine: 4, endLine: 4 },
          relationship: 'checkoutTotal relies on calculateDiscount returning the final price',
          evidenceVerified: true,
        },
      ],
    });
  });

  it('accepts a finding whose primary location is in a context file', async () => {
    const { provider } = fakeProvider(() =>
      Promise.resolve(
        output([
          crossFileFinding({
            title: 'Test now encodes the old behavior',
            location: location('./src/pricing.test.ts', 'context', 2),
            evidence: 'expect(calculateDiscount(100, 20)).toBe(80);',
            related: [],
          }),
        ]),
      ),
    );
    const result = await reviewChange(INPUT, { provider });
    expect(result.findings[0]).toMatchObject({
      origin: 'cross_file',
      fileName: 'src/pricing.test.ts',
      location: { precision: 'exact', side: 'context', startLine: 2, endLine: 2 },
      evidenceVerified: true,
    });
  });

  it('drops findings that cite a file that was not supplied, and related locations likewise', async () => {
    const { provider } = fakeProvider(() =>
      Promise.resolve(
        output([
          crossFileFinding({
            title: 'Invented',
            location: location('src/billing.ts', 'context', 3),
          }),
          crossFileFinding({
            related: [
              {
                location: location('src/invoice.ts', 'context', 9),
                relationship: 'invented caller',
                evidence: 'invoice(total)',
              },
            ],
          }),
        ]),
      ),
    );
    const result = await reviewChange(INPUT, { provider });

    expect(result.findings.map((f) => f.title)).toEqual([
      'Checkout charges the discount amount instead of the discounted price',
    ]);
    expect(result.findings[0]).toMatchObject({ origin: 'changed_file', related: [] });
    expect(result.metadata.discardedFindings).toBe(1);
    expect(result.metadata.analysisComplete).toBe(false);
    expect(result.metadata.limitations.join(' ')).toMatch(/cited a file that was not supplied/);
    expect(result.metadata.limitations.join(' ')).toMatch(/1 related location\(s\)/);
  });

  it('does not trust excluded files, impossible lines, or evidence from another file', async () => {
    const { provider } = fakeProvider(() =>
      Promise.resolve(
        output([
          crossFileFinding({
            location: location('src/cart.ts', 'context', 99),
            // Real code, but from the changed file, not from cart.ts.
            evidence: 'return price * (percent / 100);',
            related: [
              {
                // Supplied but excluded: the model never saw it.
                location: location('src/version.ts', 'context', 1),
                relationship: 'r',
                evidence: "export const VERSION = '1.0';",
              },
            ],
          }),
        ]),
      ),
    );
    const result = await reviewChange(INPUT, { provider });
    expect(result.findings[0]).toMatchObject({
      fileName: 'src/cart.ts',
      location: { precision: 'unavailable', side: 'context' },
      evidenceVerified: false,
      related: [],
    });
  });

  it('caps related locations at three per finding', async () => {
    const related = Array.from({ length: 5 }, () => ({
      location: location('src/cart.ts', 'context', 4),
      relationship: 'caller',
      evidence: 'const discounted = calculateDiscount(price, 20);',
    }));
    const { provider } = fakeProvider(() =>
      Promise.resolve(output([crossFileFinding({ related })])),
    );
    const result = await reviewChange(INPUT, { provider });
    expect(result.findings[0]?.related).toHaveLength(3);
  });

  it('reports what the AI could not determine, deduplicated', async () => {
    const note = 'What shippingFor does with a smaller value: its definition was not supplied.';
    const { provider } = fakeProvider(() =>
      Promise.resolve(output([], [note, ` ${note} `, 42, ''])),
    );
    const result = await reviewChange(INPUT, { provider });
    expect(result.summary.missingContext).toEqual([note]);
    expect(result.summary.totalFindings).toBe(0);
  });

  it('rejects context output that lacks the context fields, then retries once', async () => {
    const { provider, requests } = fakeProvider((_request, call) =>
      Promise.resolve(
        call === 1
          ? { overallAssessment: 'x', majorRisk: null, findings: [] } // no missingContext
          : output(),
      ),
    );
    await reviewChange(INPUT, { provider });
    expect(requests).toHaveLength(2);
  });

  it('uses the diff-only prompt when no supplied file is related, and says so', async () => {
    const { provider, requests } = fakeProvider(() =>
      Promise.resolve({ overallAssessment: 'Fine.', majorRisk: null, findings: [] }),
    );
    const result = await reviewChange(
      { ...INPUT, context: [{ path: 'src/version.ts', content: UNRELATED }] },
      { provider },
    );
    expect(requests[0]?.userMessage).not.toContain('<context_file');
    expect(result.metadata).toMatchObject({ scope: 'with_context', promptVersion: 'review-v2' });
    expect(result.metadata.limitations[0]).toMatch(
      /none of the 1 supplied context file had a detectable link/,
    );
  });

  it('discloses unsupplied imports and the context scope in the limitations', async () => {
    const { provider } = fakeProvider(() => Promise.resolve(output()));
    const result = await reviewChange(
      {
        ...INPUT,
        original: `import { round } from './money';\n${PRICING_ORIGINAL}`,
        modified: `import { round } from './money';\n${PRICING_MODIFIED}`,
      },
      { provider },
    );
    const limitations = result.metadata.limitations.join('\n');
    expect(limitations).toMatch(
      /Context-aware review: the change was analyzed together with 2 supplied files/,
    );
    expect(limitations).toMatch(/may not be the only callers/);
    expect(limitations).toMatch(/imports code that was not supplied: \.\/money/);
    expect(limitations).toMatch(/src\/version\.ts \(No import of, or reference to/);
  });

  it('prepares context but makes no provider call when nothing changed', async () => {
    const { provider, requests } = fakeProvider(() => Promise.resolve(output()));
    const result = await reviewChange({ ...INPUT, modified: PRICING_ORIGINAL }, { provider });
    expect(requests).toHaveLength(0);
    expect(result).toMatchObject({ status: 'no_changes', metadata: { scope: 'with_context' } });
  });

  it('maps provider errors the same way as diff-only reviews', async () => {
    const { provider } = fakeProvider(() =>
      Promise.reject(new ProviderError('rate_limited', 'slow down')),
    );
    const error: unknown = await reviewChange(INPUT, { provider }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReviewError);
    expect(error).toMatchObject({ code: 'RATE_LIMITED' });
  });
});
