import { z } from 'zod';
import { requestedFileSchema } from './repository.js';
import { findingLocationSchema, reviewFindingSchema, reviewRequestSchema } from './review.js';

/**
 * Limits for investigating one finding (Phase 5). The finding comes back from
 * the client, so it is bounded like any other user input.
 */
export const INVESTIGATION_LIMITS = {
  /** JSON size of the finding being investigated. */
  maxFindingChars: 20_000,
  /** Evidence items kept per investigation. */
  maxEvidence: 6,
  maxMissingContext: 5,
} as const;

/**
 *  - confirmed: the failing path was traced through shown code; at least one verified quote supports it.
 *  - refuted: shown code shows the problem cannot happen as described; at least one verified quote shows why.
 *  - inconclusive: the shown code cannot settle it (or the evidence could not be verified).
 */
export const INVESTIGATION_VERDICTS = ['confirmed', 'refuted', 'inconclusive'] as const;
export const investigationVerdictSchema = z.enum(INVESTIGATION_VERDICTS);
export type InvestigationVerdict = z.infer<typeof investigationVerdictSchema>;

/**
 * Body of `POST /api/investigate`: the same review request that produced the
 * finding (or the same request with files added), and the finding to check.
 * The finding is a claim to test, never trusted.
 */
export const investigateRequestSchema = z.strictObject({
  review: reviewRequestSchema,
  finding: reviewFindingSchema.superRefine((finding, ctx) => {
    if (JSON.stringify(finding).length > INVESTIGATION_LIMITS.maxFindingChars) {
      ctx.addIssue({
        code: 'custom',
        message: `The finding may be at most ${INVESTIGATION_LIMITS.maxFindingChars.toLocaleString('en-US')} characters`,
      });
    }
  }),
});

export type InvestigateRequest = z.infer<typeof investigateRequestSchema>;

/** Code the investigation cites, checked by the server against the code it was shown. */
export const investigationEvidenceSchema = z.strictObject({
  fileName: z.string().nullable(),
  location: findingLocationSchema,
  quote: z.string().min(1),
  /** Whether `quote` was found (ignoring whitespace) at the cited lines of that file (ADR-052). */
  evidenceVerified: z.boolean(),
  /** Whether this code supports the finding or shows it cannot happen. */
  supports: z.enum(['finding', 'against']),
  explanation: z.string().min(1),
});

export type InvestigationEvidence = z.infer<typeof investigationEvidenceSchema>;

/**
 * One fact the verdict rests on (Phase 8.2). `shown` facts point at a verified
 * quote (`evidence` is its index in `evidence`); `assumed` facts depend on
 * code or data that was not shown, and make the verdict inconclusive.
 */
export const investigationStepSchema = z.strictObject({
  claim: z.string().min(1),
  basis: z.enum(['shown', 'assumed']),
  evidence: z.number().int().nonnegative().nullable(),
});

export type InvestigationStep = z.infer<typeof investigationStepSchema>;

/** Response body of `POST /api/investigate`. Failures are `ApiErrorResponse`s. */
export const investigationResultSchema = z.strictObject({
  findingId: z.string(),
  verdict: investigationVerdictSchema,
  /** Two or three sentences: what was checked and what the code shows. */
  summary: z.string().min(1),
  evidence: z.array(investigationEvidenceSchema),
  /** The verdict's facts in order (empty for prompts before investigate-v2). */
  reasoning: z.array(investigationStepSchema).default([]),
  missingContext: z.array(z.string().min(1)),
  /** Repository mode: map files the AI asked to see to settle this finding. */
  requestedFiles: z.array(requestedFileSchema),
  metadata: z.strictObject({
    /** The verdict the model gave, when the server had to change it for lack of verified evidence. */
    modelVerdict: investigationVerdictSchema,
    discardedEvidence: z.number().int().nonnegative(),
    limitations: z.array(z.string().min(1)),
    /** Provider calls made, an automatic retry included. Absent from older servers. */
    providerCalls: z.number().int().min(1).max(2).optional(),
    provider: z.string(),
    model: z.string(),
    promptVersion: z.string(),
    durationMs: z.number().int().nonnegative(),
  }),
});

export type InvestigationResult = z.infer<typeof investigationResultSchema>;
