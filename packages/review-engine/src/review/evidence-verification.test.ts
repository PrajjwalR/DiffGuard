import { investigateRequestSchema } from '@ai-code-reviewer/shared';
import { describe, expect, it } from 'vitest';
import { investigateFinding } from '../investigate/investigate-finding.js';
import { fakeProvider } from '../test/fake-provider.js';
import { createCitationVerifier, MIN_EVIDENCE_CHARS } from './normalize-findings.js';

/**
 * Stage 8.6 (ADR-052): a quote counts as verified only if it is specific and
 * found at the cited lines, not anywhere in the file.
 */
const ORIGINAL = [
  'export function total(items) {',
  '  if (items.length === 0) return 0;',
  '  return items.reduce((sum, item) => sum + item.price, 0);',
  '}',
  '',
  'export function count(items) {',
  '  return items.length;',
  '}',
].join('\n');
const MODIFIED = ORIGINAL.replace(', 0);', ');');
const lines = (text: string) => text.split('\n');

const verify = createCitationVerifier({
  fileName: 'src/cart.js',
  originalLines: lines(ORIGINAL),
  modifiedLines: lines(MODIFIED),
  contextFiles: [
    {
      path: 'src/view.js',
      lines: [
        'import { total } from "./cart";',
        'const a = 1;',
        'const hidden = total([]);',
        'export const b = 2;',
      ],
      ranges: [
        [1, 2],
        [4, 4],
      ],
    },
  ],
});
const at = (
  side: 'original' | 'modified' | 'context',
  start: number | null,
  end = start,
  file = 'src/cart.js',
) => ({
  file,
  side,
  startLine: start,
  endLine: end,
});

describe('evidence verification (Stage 8.6)', () => {
  it('accepts a specific quote found at the cited lines (± 2)', () => {
    const quote = '  return items.reduce((sum, item) => sum + item.price);';
    expect(verify(at('modified', 3), quote)?.evidenceVerified).toBe(true);
    expect(verify(at('modified', 5), quote)?.evidenceVerified).toBe(true);
  });

  it('rejects a real quote cited at the wrong lines', () => {
    const quote = '  return items.reduce((sum, item) => sum + item.price);';
    expect(verify(at('modified', 7), quote)?.evidenceVerified).toBe(false);
  });

  it('rejects a quote from the other version at exact lines, but accepts it without lines', () => {
    const fromA = '  return items.reduce((sum, item) => sum + item.price, 0);';
    expect(verify(at('modified', 3), fromA)?.evidenceVerified).toBe(false);
    expect(verify(at('original', 3), fromA)?.evidenceVerified).toBe(true);
    expect(verify(at('modified', null), fromA)?.evidenceVerified).toBe(true);
  });

  it(`rejects quotes shorter than ${MIN_EVIDENCE_CHARS} non-space characters`, () => {
    expect(verify(at('modified', 4), '}')?.evidenceVerified).toBe(false);
    expect(verify(at('modified', 7), 'return')?.evidenceVerified).toBe(false);
    expect(verify(at('modified', 7), '  return items.length;')?.evidenceVerified).toBe(true);
  });

  it('never verifies lines of a related file that were not shown, even near the cited ones', () => {
    expect(
      verify(at('context', 2, 2, 'src/view.js'), 'const hidden = total([]);')?.evidenceVerified,
    ).toBe(false);
    expect(
      verify(at('context', 2, 2, 'src/view.js'), 'const a = 1; // shown')?.evidenceVerified,
    ).toBe(false);
  });

  it('makes an investigation that "confirms" with a misplaced quote inconclusive', async () => {
    const { provider } = fakeProvider(() =>
      Promise.resolve({
        verdict: 'confirmed',
        summary: 'reduce has no initial value.',
        evidence: [
          {
            location: { file: 'src/cart.js', side: 'modified', startLine: 7, endLine: 7 },
            quote: '  return items.reduce((sum, item) => sum + item.price);',
            supports: 'finding',
            explanation: 'No initial value.',
          },
        ],
        reasoning: [{ claim: 'reduce has no initial value.', basis: 'shown', evidence: 1 }],
        missingContext: [],
        requestedFiles: [],
      }),
    );
    const result = await investigateFinding(
      investigateRequestSchema.parse({
        review: { original: ORIGINAL, modified: MODIFIED, fileName: 'src/cart.js' },
        finding: {
          id: 'F1',
          title: 'reduce without initial value',
          severity: 'high',
          category: 'edge_case',
          summary: 's',
          explanation: 'e',
          whyIncorrect: 'w',
          trigger: 't',
          impact: 'i',
          fileName: 'src/cart.js',
          location: { precision: 'exact', side: 'modified', startLine: 3, endLine: 3 },
          evidence: '  return items.reduce((sum, item) => sum + item.price);',
          evidenceVerified: true,
          remediation: 'r',
          confidence: 'high',
        },
      }),
      { provider },
    );
    expect(result.evidence[0]?.evidenceVerified).toBe(false);
    expect(result.verdict).toBe('inconclusive');
  });
});
