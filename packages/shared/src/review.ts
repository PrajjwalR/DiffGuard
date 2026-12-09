import { z } from 'zod';
import { compareRequestSchema, countLines } from './compare.js';
import {
  CONTEXT_LIMITS,
  contextFilesSchema,
  contextPathProblem,
  contextSummarySchema,
  looksBinary,
  normalizeContextPath,
} from './context.js';
import {
  repositoryMapChars,
  repositoryMapSchema,
  repositorySummarySchema,
  requestedFileSchema,
} from './repository.js';
import { describeChangeSecretFinding, detectChangeSecrets } from './secrets.js';

/**
 * Review input limits. Stricter than comparison limits because every review
 * sends both versions to a paid AI provider.
 */
export const REVIEW_LIMITS = {
  maxCharsPerVersion: 60_000,
  maxLinesPerVersion: 2_000,
  /** Changed files reviewed together in one call (Stage 8.3, owner decision). */
  maxChangedFiles: 5,
  /**
   * Everything one review may send: all changed versions, related files, and the
   * repository map. Equal to the largest single-file review (2 × 60,000 + 150,000),
   * so multi-file reviews share the existing maximum instead of raising it.
   */
  maxTotalChars: 270_000,
} as const;

/** Severity levels, most severe first. */
export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'] as const;
export const severitySchema = z.enum(SEVERITIES);
export type Severity = z.infer<typeof severitySchema>;

export const FINDING_CATEGORIES = [
  'logic',
  'regression',
  'edge_case',
  'error_handling',
  'security',
  'concurrency',
  'data_integrity',
  'other',
] as const;
export const findingCategorySchema = z.enum(FINDING_CATEGORIES);
export type FindingCategory = z.infer<typeof findingCategorySchema>;

/**
 * How strongly the supplied code supports a finding, as judged by the model.
 * Deliberately ordinal, not a percentage: it is not a calibrated probability.
 *  - high:   the failing path is traced through the supplied code.
 *  - medium: strong evidence, but one link depends on code or data not supplied.
 *  - low:    plausible concern that needs verification.
 */
export const CONFIDENCE_LEVELS = ['high', 'medium', 'low'] as const;
export const confidenceSchema = z.enum(CONFIDENCE_LEVELS);
export type Confidence = z.infer<typeof confidenceSchema>;

/**
 * Another file changed by the same commit or pull request, reviewed together
 * with the Step 1 file (Stage 8.3). Its path is required and held to the
 * context path rules.
 */
export const additionalChangeSchema = z.strictObject({
  fileName: z
    .string()
    .transform(normalizeContextPath)
    .superRefine((path, ctx) => {
      const problem = contextPathProblem(path);
      if (problem) ctx.addIssue({ code: 'custom', message: problem });
    }),
  original: z.string().refine((text) => !looksBinary(text), 'Binary content is not supported'),
  modified: z.string().refine((text) => !looksBinary(text), 'Binary content is not supported'),
  /** The user confirmed that "possible secret" findings in this change are not real secrets. */
  acknowledgeSecretWarning: z.boolean().optional(),
});

export type AdditionalChange = z.infer<typeof additionalChangeSchema>;

/**
 * What the review looks for (Stage 8.4):
 *  - general: bugs and regressions of every kind (default).
 *  - security: only security defects, each traced from an untrusted source to a sensitive sink.
 */
export const REVIEW_FOCUSES = ['general', 'security'] as const;
export const reviewFocusSchema = z.enum(REVIEW_FOCUSES);
export type ReviewFocus = z.infer<typeof reviewFocusSchema>;

/**
 * How the review was assembled:
 *  - files: the changed file plus related files the user supplied (default).
 *  - repository: the same, plus a map of related paths from the user's project
 *    folder (`repository`), so the AI knows which related files exist.
 */
export const REVIEW_MODES = ['files', 'repository'] as const;
export const reviewModeSchema = z.enum(REVIEW_MODES);
export type ReviewMode = z.infer<typeof reviewModeSchema>;

/**
 * Body of `POST /api/review`: the same inputs as a comparison, within review
 * limits, plus optional related files the user chose to supply as context and,
 * in repository mode, the repository map. The map counts inside the context
 * character budget.
 */
export const reviewRequestSchema = compareRequestSchema
  .omit({ contextLines: true, wordDiff: true })
  .extend({
    context: contextFilesSchema.optional(),
    mode: reviewModeSchema.optional(),
    repository: repositoryMapSchema.optional(),
    focus: reviewFocusSchema.optional(),
    /**
     * The user confirmed that "possible secret" findings in the changed file
     * (version A or B) are not real secrets (Stage 8.10, ADR-054).
     */
    acknowledgeSecretWarning: z.boolean().optional(),
    /** Other files of the same change, reviewed in the same call (Stage 8.3). */
    additionalChanges: z
      .array(additionalChangeSchema)
      .max(
        REVIEW_LIMITS.maxChangedFiles - 1,
        `A review may include at most ${REVIEW_LIMITS.maxChangedFiles} changed files`,
      )
      .optional(),
  })
  .superRefine((request, ctx) => {
    // Changed code follows the related-file secret rules (ADR-038, ADR-054).
    for (const [path, change] of [
      [[], request] as const,
      ...(request.additionalChanges ?? []).map(
        (change, index) => [['additionalChanges', index], change] as const,
      ),
    ]) {
      const fileName = 'fileName' in change ? change.fileName : undefined;
      for (const finding of detectChangeSecrets(change.original, change.modified)) {
        if (finding.confidence === 'possible' && change.acknowledgeSecretWarning === true) continue;
        ctx.addIssue({
          code: 'custom',
          path: [...path, finding.side],
          message: describeChangeSecretFinding(finding, fileName ?? undefined),
        });
      }
    }
    const changedPaths = new Set(
      [
        request.fileName ? normalizeContextPath(request.fileName) : '',
        request.repository?.changedPath ?? '',
        ...(request.additionalChanges ?? []).map((change) => change.fileName),
      ]
        .filter((path) => path !== '')
        .map((path) => path.toLowerCase()),
    );
    request.context?.forEach((file, index) => {
      if (changedPaths.has(file.path.toLowerCase())) {
        ctx.addIssue({
          code: 'custom',
          path: ['context', index, 'path'],
          message: `"${file.path}" is the changed file itself; supply it as Version A/B, not as context`,
        });
      }
    });
    if ((request.mode === 'repository') !== (request.repository !== undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['repository'],
        message:
          request.mode === 'repository'
            ? 'Repository mode needs a repository map'
            : 'A repository map is only accepted in repository mode',
      });
    }
    if (request.repository) {
      const contextChars = (request.context ?? []).reduce(
        (sum, file) => sum + file.content.length,
        0,
      );
      const total = contextChars + repositoryMapChars(request.repository);
      if (total > CONTEXT_LIMITS.maxTotalChars) {
        ctx.addIssue({
          code: 'custom',
          path: ['repository'],
          message: `Context files and the repository map may total at most ${CONTEXT_LIMITS.maxTotalChars.toLocaleString('en-US')} characters`,
        });
      }
    }
    const versionProblem = (text: string) =>
      text.length > REVIEW_LIMITS.maxCharsPerVersion
        ? `AI review accepts at most ${REVIEW_LIMITS.maxCharsPerVersion.toLocaleString('en-US')} characters per version`
        : countLines(text) > REVIEW_LIMITS.maxLinesPerVersion
          ? `AI review accepts at most ${REVIEW_LIMITS.maxLinesPerVersion.toLocaleString('en-US')} lines per version`
          : null;
    for (const side of ['original', 'modified'] as const) {
      const problem = versionProblem(request[side]);
      if (problem) ctx.addIssue({ code: 'custom', path: [side], message: problem });
    }

    const additional = request.additionalChanges ?? [];
    if (additional.length > 0) {
      const primary = request.fileName ? normalizeContextPath(request.fileName) : '';
      if (primary === '' || contextPathProblem(primary) !== null) {
        ctx.addIssue({
          code: 'custom',
          path: ['fileName'],
          message: 'Reviewing several changed files needs a valid path for each of them',
        });
      }
      const seen = new Set([primary.toLowerCase()]);
      additional.forEach((change, index) => {
        for (const side of ['original', 'modified'] as const) {
          const problem = versionProblem(change[side]);
          if (problem) {
            ctx.addIssue({
              code: 'custom',
              path: ['additionalChanges', index, side],
              message: problem,
            });
          }
        }
        const key = change.fileName.toLowerCase();
        if (seen.has(key)) {
          ctx.addIssue({
            code: 'custom',
            path: ['additionalChanges', index, 'fileName'],
            message: `"${change.fileName}" is listed more than once`,
          });
        }
        seen.add(key);
      });
    }
    const total =
      [request, ...additional].reduce(
        (sum, change) => sum + change.original.length + change.modified.length,
        0,
      ) +
      (request.context ?? []).reduce((sum, file) => sum + file.content.length, 0) +
      (request.repository ? repositoryMapChars(request.repository) : 0);
    if (total > REVIEW_LIMITS.maxTotalChars) {
      ctx.addIssue({
        code: 'custom',
        path: ['additionalChanges'],
        message: `A review may send at most ${REVIEW_LIMITS.maxTotalChars.toLocaleString('en-US')} characters in total (changed files, related files, and the repository map)`,
      });
    }
  });

export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

/**
 * Which code a location refers to: a version of the changed file, or a
 * supplied context file (named by the finding's or related entry's `fileName`).
 */
export const LOCATION_SIDES = ['original', 'modified', 'context'] as const;
export const locationSideSchema = z.enum(LOCATION_SIDES);
export type LocationSide = z.infer<typeof locationSideSchema>;

/** Where a finding points. Line numbers are 1-based within the given version or file. */
export const findingLocationSchema = z.discriminatedUnion('precision', [
  z.strictObject({
    precision: z.literal('exact'),
    side: locationSideSchema,
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
  }),
  z.strictObject({
    /** The model gave no line numbers, or they did not exist in the stated version. */
    precision: z.literal('unavailable'),
    side: locationSideSchema.nullable(),
  }),
]);

export type FindingLocation = z.infer<typeof findingLocationSchema>;

/** Code in another place that participates in a finding, e.g. a caller in a context file. */
export const relatedLocationSchema = z.strictObject({
  fileName: z.string().nullable(),
  location: findingLocationSchema,
  /** How this code relates to the finding, e.g. "calls applyDiscount and expects a price". */
  relationship: z.string().min(1),
  evidence: z.string().min(1),
  /** Whether `evidence` was found (ignoring whitespace) at the cited lines of that file (ADR-052). */
  evidenceVerified: z.boolean(),
});

export type RelatedLocation = z.infer<typeof relatedLocationSchema>;

/**
 * Where a finding comes from, decided by the server from validated locations:
 *  - changed_file: the defect and its evidence are within the changed file.
 *  - cross_file: a verified location in a supplied context file is involved.
 */
export const FINDING_ORIGINS = ['changed_file', 'cross_file'] as const;
export const findingOriginSchema = z.enum(FINDING_ORIGINS);
export type FindingOrigin = z.infer<typeof findingOriginSchema>;

export const reviewFindingSchema = z.strictObject({
  /** Stable within one review: `F1`, `F2`, … in display order. */
  id: z.string().regex(/^F\d+$/),
  title: z.string().min(1),
  severity: severitySchema,
  category: findingCategorySchema,
  summary: z.string().min(1),
  explanation: z.string().min(1),
  whyIncorrect: z.string().min(1),
  trigger: z.string().min(1),
  impact: z.string().min(1),
  fileName: z.string().nullable(),
  location: findingLocationSchema,
  evidence: z.string().min(1),
  /** Whether `evidence` was found (ignoring whitespace) at the cited lines of the submitted code (ADR-052). */
  evidenceVerified: z.boolean(),
  remediation: z.string().min(1),
  confidence: confidenceSchema,
  /** Defaults keep Phase 2 (single-file) findings valid unchanged. */
  origin: findingOriginSchema.default('changed_file'),
  related: z.array(relatedLocationSchema).default([]),
});

export type ReviewFinding = z.infer<typeof reviewFindingSchema>;

const severityCountsSchema = z.strictObject({
  critical: z.number().int().nonnegative(),
  high: z.number().int().nonnegative(),
  medium: z.number().int().nonnegative(),
  low: z.number().int().nonnegative(),
  info: z.number().int().nonnegative(),
});

export type SeverityCounts = z.infer<typeof severityCountsSchema>;

/**
 * Response body of `POST /api/review`.
 *  - `completed`: the AI reviewed the change (`findings` may be empty).
 *  - `no_changes`: the versions have no line differences, so no AI call was made.
 * Failures are returned as `ApiErrorResponse`, never as a partial result.
 */
export const reviewResultSchema = z.strictObject({
  status: z.enum(['completed', 'no_changes']),
  summary: z.strictObject({
    overallAssessment: z.string().min(1),
    majorRisk: z.string().nullable(),
    totalFindings: z.number().int().nonnegative(),
    bySeverity: severityCountsSchema,
    /** Things the AI said it could not determine because the code was not supplied. */
    missingContext: z.array(z.string().min(1)).default([]),
    /**
     * Repository mode: files from the map, not supplied, that the AI asked to
     * see. Validated by the server against the map.
     */
    requestedFiles: z.array(requestedFileSchema).default([]),
  }),
  findings: z.array(reviewFindingSchema),
  metadata: z.strictObject({
    fileName: z.string().nullable(),
    language: z.string().nullable(),
    /**
     *  - diff_only: only the two versions of the changed file were analyzed.
     *  - with_context: supplied related files were analyzed too (see `context`).
     *  - repository: a repository map was sent too (see `repository`).
     */
    scope: z.enum(['diff_only', 'with_context', 'repository']),
    /** What the context builder prepared; `null` for diff-only reviews. */
    context: contextSummarySchema.nullable().default(null),
    /** What was sent from the repository map; `null` unless in repository mode. */
    repository: repositorySummarySchema.nullable().default(null),
    /** What the review looked for (Stage 8.4). */
    focus: reviewFocusSchema.default('general'),
    /**
     * Every changed file of a multi-file review (Stage 8.3), the Step 1 file first.
     * Empty for single-file reviews.
     */
    changes: z
      .array(
        z.strictObject({
          fileName: z.string(),
          language: z.string().nullable(),
          additions: z.number().int().nonnegative(),
          deletions: z.number().int().nonnegative(),
          /** false: the two versions are identical, so the file was not sent. */
          hasChanges: z.boolean(),
        }),
      )
      .default([]),
    /** `true` when every step ran and no findings had to be discarded. */
    analysisComplete: z.boolean(),
    /** Findings the model returned that failed validation and were dropped. */
    discardedFindings: z.number().int().nonnegative(),
    limitations: z.array(z.string().min(1)),
    /** Provider calls made, an automatic retry included (0: no AI call). Absent from older servers. */
    providerCalls: z.number().int().min(0).max(2).optional(),
    /** `null` when no AI call was made. */
    provider: z.string().nullable(),
    model: z.string().nullable(),
    promptVersion: z.string().nullable(),
    durationMs: z.number().int().nonnegative(),
  }),
});

export type ReviewResult = z.infer<typeof reviewResultSchema>;
