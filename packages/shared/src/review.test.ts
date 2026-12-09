import { describe, expect, it } from 'vitest';
import { COMPARE_LIMITS } from './compare.js';
import { REVIEW_LIMITS, reviewFindingSchema, reviewRequestSchema } from './review.js';

describe('REVIEW_LIMITS', () => {
  it('never exceeds the comparison limits', () => {
    expect(REVIEW_LIMITS.maxCharsPerVersion).toBeLessThanOrEqual(COMPARE_LIMITS.maxCharsPerVersion);
    expect(REVIEW_LIMITS.maxLinesPerVersion).toBeLessThanOrEqual(COMPARE_LIMITS.maxLinesPerVersion);
  });
});

describe('reviewRequestSchema', () => {
  it('accepts a normal request and trims metadata', () => {
    expect(reviewRequestSchema.parse({ original: 'a', modified: 'b', fileName: ' x.ts ' })).toEqual(
      { original: 'a', modified: 'b', fileName: 'x.ts' },
    );
  });

  it('rejects contextLines, which only applies to comparisons', () => {
    expect(
      reviewRequestSchema.safeParse({ original: 'a', modified: 'b', contextLines: 3 }).success,
    ).toBe(false);
  });

  it('enforces the stricter review character limit with a field-specific message', () => {
    const result = reviewRequestSchema.safeParse({
      original: 'a',
      modified: 'x'.repeat(REVIEW_LIMITS.maxCharsPerVersion + 1),
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['modified']);
    expect(result.error?.issues[0]?.message).toMatch(/AI review accepts at most/);
  });

  it('enforces the review line limit', () => {
    const tooManyLines = 'x\n'.repeat(REVIEW_LIMITS.maxLinesPerVersion + 1);
    expect(reviewRequestSchema.safeParse({ original: tooManyLines, modified: '' }).success).toBe(
      false,
    );
  });
});

describe('reviewFindingSchema', () => {
  const finding = {
    id: 'F1',
    title: 'Discount silently ignored for unknown codes',
    severity: 'medium',
    category: 'regression',
    summary: 's',
    explanation: 'e',
    whyIncorrect: 'w',
    trigger: 't',
    impact: 'i',
    fileName: 'cart.js',
    location: { precision: 'exact', side: 'modified', startLine: 2, endLine: 2 },
    evidence: 'const discount = DISCOUNTS[code] ?? 0;',
    evidenceVerified: true,
    remediation: 'r',
    confidence: 'high',
  };

  it('accepts a complete finding', () => {
    expect(reviewFindingSchema.parse(finding)).toEqual({
      ...finding,
      origin: 'changed_file',
      related: [],
    });
  });

  it('accepts an unavailable location without line numbers', () => {
    expect(
      reviewFindingSchema.safeParse({
        ...finding,
        location: { precision: 'unavailable', side: null },
      }).success,
    ).toBe(true);
  });

  it('rejects line numbers on an unavailable location', () => {
    expect(
      reviewFindingSchema.safeParse({
        ...finding,
        location: { precision: 'unavailable', side: 'modified', startLine: 1 },
      }).success,
    ).toBe(false);
  });

  it('rejects unknown severities, numeric confidence, and empty required text', () => {
    expect(reviewFindingSchema.safeParse({ ...finding, severity: 'blocker' }).success).toBe(false);
    expect(reviewFindingSchema.safeParse({ ...finding, confidence: 0.9 }).success).toBe(false);
    expect(reviewFindingSchema.safeParse({ ...finding, impact: '' }).success).toBe(false);
  });
});

describe('reviewRequestSchema and display-only compare options', () => {
  it('rejects wordDiff, which only affects how a comparison is displayed', () => {
    const result = reviewRequestSchema.safeParse({ original: 'a', modified: 'b', wordDiff: true });
    expect(result.success).toBe(false);
  });
});
