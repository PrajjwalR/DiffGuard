import { investigationVerdictSchema } from '@ai-code-reviewer/shared';
import { z } from 'zod';
import { toSupportedSubset } from '../review/model-output.js';

const text = z.string().refine((value) => value.trim() !== '', 'must not be blank');

/** What the model returns when investigating one finding. */
export const modelInvestigationOutputSchema = z.strictObject({
  verdict: investigationVerdictSchema.describe(
    'confirmed: failing path traced through shown code. refuted: shown code shows it cannot happen as described. inconclusive: depends on code or data not shown.',
  ),
  summary: text.describe(
    'Two or three sentences: what you checked and what the code shows. Name the decisive lines.',
  ),
  evidence: z
    .array(
      z.strictObject({
        location: z.strictObject({
          file: text.describe(
            'The changed file path for side "original"/"modified", or a <context_file> path for side "context".',
          ),
          side: z.enum(['original', 'modified', 'context']),
          startLine: z
            .number()
            .int()
            .nullable()
            .describe('First line exactly as numbered in that listing, or null if unsure.'),
          endLine: z.number().int().nullable().describe('Last line, or null.'),
        }),
        quote: text.describe(
          'Code copied verbatim from that location: contiguous lines, no line-number prefixes, no ellipses.',
        ),
        supports: z
          .enum(['finding', 'against'])
          .describe('finding: this code makes the problem happen. against: this code prevents it.'),
        explanation: text.describe('One sentence: what this code shows about the finding.'),
      }),
    )
    .describe('Up to 6 quotes, most decisive first.'),
  missingContext: z
    .array(text)
    .describe('Specific questions only unshown code could answer. Empty if none.'),
  requestedFiles: z
    .array(z.strictObject({ path: text, reason: text }))
    .describe(
      'Only when a <repository_map> is given: up to 5 [not supplied] files whose content would settle the verdict, paths exactly as in the map. Otherwise empty.',
    ),
});

/** v2 (Phase 8.2): the verdict's facts in order, each shown (with a quote) or assumed. */
export const modelReasoningStepSchema = z.strictObject({
  claim: text.describe('One fact the verdict needs, in one sentence.'),
  basis: z
    .enum(['shown', 'assumed'])
    .describe(
      'shown: a quoted line establishes it. assumed: it depends on code or data not shown.',
    ),
  evidence: z
    .number()
    .int()
    .nullable()
    .describe(
      'For a shown step: the number of the evidence quote (1 = first). Null for assumed steps.',
    ),
});

export const modelInvestigationOutputSchemaV2 = modelInvestigationOutputSchema.extend({
  reasoning: z
    .array(modelReasoningStepSchema)
    .describe(
      'The facts the verdict rests on, in order from trigger to outcome, assumed ones included.',
    ),
});

/** Parsing envelope: evidence and lists are validated item by item afterwards. */
export const modelInvestigationEnvelopeSchema = modelInvestigationOutputSchema.extend({
  evidence: z.array(z.unknown()),
  missingContext: z.array(z.unknown()),
  requestedFiles: z.array(z.unknown()),
});

export const modelInvestigationEnvelopeSchemaV2 = modelInvestigationEnvelopeSchema.extend({
  reasoning: z.array(z.unknown()),
});

export const modelEvidenceSchema = modelInvestigationOutputSchema.shape.evidence.element;

export function investigationOutputJsonSchema(): Record<string, unknown> {
  return toSupportedSubset(z.toJSONSchema(modelInvestigationOutputSchema)) as Record<
    string,
    unknown
  >;
}

export function investigationOutputJsonSchemaV2(): Record<string, unknown> {
  return toSupportedSubset(z.toJSONSchema(modelInvestigationOutputSchemaV2)) as Record<
    string,
    unknown
  >;
}
