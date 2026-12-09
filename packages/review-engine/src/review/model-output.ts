import { confidenceSchema, findingCategorySchema, severitySchema } from '@ai-code-reviewer/shared';
import { z } from 'zod';

const text = z.string().refine((value) => value.trim() !== '', 'must not be blank');

/**
 * One finding as the model reports it. The server later adds an id, verifies
 * the location and evidence against the submitted code, and normalizes it.
 */
export const modelFindingSchema = z.strictObject({
  title: text.describe('Short, specific statement of the defect.'),
  severity: severitySchema,
  category: findingCategorySchema,
  summary: text.describe('One sentence describing the problem.'),
  explanation: text.describe('What the changed code does and how it leads to the problem.'),
  whyIncorrect: text.describe(
    'Why this behavior is wrong, compared to the original or the evident intent.',
  ),
  trigger: text.describe('Concrete inputs, state, or timing under which the problem occurs.'),
  impact: text.describe('What goes wrong for users or the system when it occurs.'),
  location: z.strictObject({
    side: z
      .enum(['original', 'modified'])
      .describe(
        'Which version the line numbers refer to. Use "modified" unless the problem is a removed line.',
      ),
    startLine: z
      .number()
      .int()
      .nullable()
      .describe(
        'First relevant line number exactly as shown in the numbered listing, or null if unsure.',
      ),
    endLine: z
      .number()
      .int()
      .nullable()
      .describe('Last relevant line number, or null for a single line or if unsure.'),
  }),
  evidence: text.describe(
    'The relevant code quoted verbatim from the stated version: contiguous lines, no line-number prefixes, no ellipses.',
  ),
  remediation: text.describe('Smallest reasonable direction for fixing it. Not a full patch.'),
  confidence: confidenceSchema.describe(
    'high: failing path traced through the supplied code. medium: one link depends on code not supplied. low: plausible, needs verification.',
  ),
});

export type ModelFinding = z.infer<typeof modelFindingSchema>;

/** The full structure the model must return. Used to build the provider JSON Schema. */
export const modelReviewOutputSchema = z.strictObject({
  overallAssessment: text.describe(
    'Two or three sentences: what the change does and whether it introduces real problems.',
  ),
  majorRisk: z
    .string()
    .nullable()
    .describe('The single most important risk in one sentence, or null if there is none.'),
  findings: z.array(modelFindingSchema).describe('Empty when no defect is supported by the code.'),
});

/**
 * Envelope used when parsing: findings are validated one by one, so a single
 * malformed finding can be dropped without discarding the whole review.
 */
export const modelReviewEnvelopeSchema = modelReviewOutputSchema.extend({
  findings: z.array(z.unknown()),
});

const contextLocationSchema = z.strictObject({
  file: text.describe(
    'Path exactly as written in the input: the changed file path for side "original"/"modified", or a <context_file> path for side "context". Never a file that was not supplied.',
  ),
  side: z
    .enum(['original', 'modified', 'context'])
    .describe(
      'original or modified: a version of the changed file. context: a supplied context file.',
    ),
  startLine: z
    .number()
    .int()
    .nullable()
    .describe(
      "First relevant line number exactly as shown in that file's numbered listing, or null if unsure.",
    ),
  endLine: z
    .number()
    .int()
    .nullable()
    .describe('Last relevant line number, or null for a single line or if unsure.'),
});

/** A finding from a context-aware review: may point at, and relate, several files. */
export const modelContextFindingSchema = modelFindingSchema.extend({
  location: contextLocationSchema.describe('Where the defect is (the primary affected code).'),
  evidence: text.describe(
    "Code quoted verbatim from the primary location's file and version: contiguous lines, no line-number prefixes, no ellipses.",
  ),
  related: z
    .array(
      z.strictObject({
        location: contextLocationSchema,
        relationship: text.describe(
          'How this code participates, e.g. "calls applyDiscount and expects the final price".',
        ),
        evidence: text.describe('Code quoted verbatim from this related location.'),
      }),
    )
    .describe(
      'Up to 3 other locations involved in the defect (callers, implementations, tests). Empty for single-location findings.',
    ),
});

export type ModelContextFinding = z.infer<typeof modelContextFindingSchema>;

export const modelContextReviewOutputSchema = z.strictObject({
  overallAssessment: modelReviewOutputSchema.shape.overallAssessment,
  majorRisk: modelReviewOutputSchema.shape.majorRisk,
  missingContext: z
    .array(text)
    .describe(
      'Specific questions the supplied code could not answer, e.g. "How formatPrice handles negative values: its file was not supplied." Empty if none.',
    ),
  findings: z
    .array(modelContextFindingSchema)
    .describe('Empty when no defect is supported by the supplied code.'),
});

export const modelContextReviewEnvelopeSchema = modelContextReviewOutputSchema.extend({
  missingContext: z.array(z.unknown()),
  findings: z.array(z.unknown()),
});

/** Repository mode: the context output plus files from the repository map the model asks to see. */
export const modelRepoReviewOutputSchema = modelContextReviewOutputSchema.extend({
  requestedFiles: z
    .array(
      z.strictObject({
        path: text.describe(
          'Path exactly as written in <repository_map>, of a file marked "not supplied".',
        ),
        reason: text.describe(
          'One sentence: which question or finding its content would settle, e.g. "Whether checkout.ts still passes a percentage to applyDiscount."',
        ),
      }),
    )
    .describe(
      'Up to 5 not-supplied files from the repository map whose content would settle a missingContext question or confirm or rule out a finding. Empty if none would.',
    ),
});

export const modelRepoReviewEnvelopeSchema = modelContextReviewEnvelopeSchema.extend({
  requestedFiles: z.array(z.unknown()),
});

/**
 * Keywords outside the JSON Schema subset that structured-output APIs accept.
 * Their constraints are still enforced by our own Zod validation.
 */
const UNSUPPORTED_KEYWORDS = new Set([
  '$schema',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'minItems',
  'maxItems',
  'uniqueItems',
]);

/**
 * Removes unsupported keywords and rewrites `type: [a, b]` unions as `anyOf`,
 * which is the documented way to express nullable fields.
 */
export function toSupportedSubset(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(toSupportedSubset);
  if (typeof node !== 'object' || node === null) return node;

  const entries = Object.entries(node)
    .filter(([key]) => !UNSUPPORTED_KEYWORDS.has(key))
    .map(([key, value]) => [key, toSupportedSubset(value)] as const);
  const result: Record<string, unknown> = Object.fromEntries(entries);

  if (Array.isArray(result.type)) {
    const { type: types, ...rest } = result;
    return { ...rest, anyOf: (types as unknown[]).map((type) => ({ type })) };
  }
  return result;
}

/** JSON Schema for the model output, restricted to the widely supported subset. */
export function reviewOutputJsonSchema(): Record<string, unknown> {
  return toSupportedSubset(z.toJSONSchema(modelReviewOutputSchema)) as Record<string, unknown>;
}

/** JSON Schema for context-aware review output. */
export function contextReviewOutputJsonSchema(): Record<string, unknown> {
  return toSupportedSubset(z.toJSONSchema(modelContextReviewOutputSchema)) as Record<
    string,
    unknown
  >;
}

/** JSON Schema for repository-mode review output. */
export function repoReviewOutputJsonSchema(): Record<string, unknown> {
  return toSupportedSubset(z.toJSONSchema(modelRepoReviewOutputSchema)) as Record<string, unknown>;
}
