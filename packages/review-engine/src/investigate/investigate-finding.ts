import { INVESTIGATION_LIMITS } from '@ai-code-reviewer/shared';
import type {
  InvestigateRequest,
  InvestigationEvidence,
  InvestigationResult,
  InvestigationStep,
  InvestigationVerdict,
} from '@ai-code-reviewer/shared';
import type { AiProvider } from '../ai/provider.js';
import { prepareContext } from '../context/prepare-context.js';
import { computeDiff } from '../diff/compute-diff.js';
import { splitLines } from '../diff/split-lines.js';
import { createCitationVerifier } from '../review/normalize-findings.js';
import { prepareRepository, validateRequestedFiles } from '../review/repository.js';
import { DEFAULT_REVIEW_TIMEOUT_MS } from '../review/review-change.js';
import { ReviewError } from '../review/review-error.js';
import { callStructured, retryLimitation } from '../review/structured-call.js';
import type { RetryEvent } from '../review/structured-call.js';
import type { InvestigatePrompt } from './investigate-v1.js';
import { investigatePromptV2 } from './investigate-v2.js';
import {
  investigationOutputJsonSchema,
  investigationOutputJsonSchemaV2,
  modelEvidenceSchema,
  modelInvestigationEnvelopeSchema,
  modelInvestigationEnvelopeSchemaV2,
  modelReasoningStepSchema,
} from './model-output.js';

export interface InvestigateOptions {
  provider: AiProvider | null;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  /** Provider calls allowed in total, retries included (1 = no automatic retry; at most 2). */
  maxAttempts?: number;
  retryBaseDelayMs?: number | undefined;
  onRetry?: ((event: RetryEvent) => void) | undefined;
  prompt?: InvestigatePrompt;
  now?: () => number;
}

const OUTPUT_JSON_SCHEMA = investigationOutputJsonSchema();
const OUTPUT_JSON_SCHEMA_V2 = investigationOutputJsonSchemaV2();
/** Reasoning steps kept per investigation. */
const MAX_STEPS = 8;

const BASE_LIMITATION =
  'An AI re-checked this one finding against the code that was sent. The verdict is an assessment to verify, not proof; code that was not sent was not considered.';

const cleanNotes = (notes: readonly unknown[]) =>
  [
    ...new Set(
      notes.flatMap((note) => (typeof note === 'string' && note.trim() ? [note.trim()] : [])),
    ),
  ].slice(0, INVESTIGATION_LIMITS.maxMissingContext);

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/**
 * Why a confirmed or refuted verdict cannot stand, or null when it can. Any
 * verdict needs a verified quote on its side. With reasoning (investigate-v2,
 * ADR-049) every step must also be shown, i.e. backed by a verified quote: a
 * single assumed or unbacked step makes the verdict inconclusive. `reasoning`
 * is null for prompts without reasoning (investigate-v1, the Phase 5 rule).
 */
function verdictProblem(
  verdict: InvestigationVerdict,
  evidence: readonly InvestigationEvidence[],
  reasoning: readonly InvestigationStep[] | null,
  malformedSteps: number,
): string | null {
  if (verdict === 'inconclusive') return null;
  const side = verdict === 'confirmed' ? 'finding' : 'against';
  if (!evidence.some((item) => item.supports === side && item.evidenceVerified)) {
    return 'none of its quotes for that could be found in the code';
  }
  if (reasoning === null) return null;
  if (reasoning.length === 0 && malformedSteps === 0) return 'it gave no step-by-step reasoning';
  const assumed = reasoning.filter((step) => step.basis === 'assumed');
  if (assumed.length > 0) {
    return `it rests on ${plural(assumed.length, 'an assumption', 'assumptions')} that the code shown does not establish: ${assumed.map((step) => `"${step.claim}"`).join('; ')}`;
  }
  const unbacked =
    reasoning.filter(
      (step) => step.evidence === null || evidence[step.evidence]?.evidenceVerified !== true,
    ).length + malformedSteps;
  if (unbacked > 0) {
    return `${unbacked} ${plural(unbacked, 'step', 'steps')} of its reasoning ${plural(unbacked, 'cites', 'cite')} no verified code`;
  }
  return null;
}

/**
 * Investigates one finding of a review (Phase 5): the same code the review was
 * given, plus the finding as a claim to test, in one AI call. Every quote is
 * checked against the code shown; a verdict without verified evidence becomes
 * "inconclusive". Throws `ReviewError` for every expected failure.
 */
export async function investigateFinding(
  input: InvestigateRequest,
  options: InvestigateOptions,
): Promise<InvestigationResult> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const prompt: InvestigatePrompt = options.prompt ?? investigatePromptV2;
  const { review, finding } = input;
  const provider = options.provider;
  if (!provider) {
    throw new ReviewError(
      'PROVIDER_NOT_CONFIGURED',
      'AI review is not configured on the server. Set the API key for the configured provider (see apps/api/.env.example) and restart the API.',
    );
  }

  const diff = computeDiff(review);
  const map = review.mode === 'repository' ? (review.repository ?? null) : null;
  const context =
    map || (review.context && review.context.length > 0)
      ? prepareContext({
          fileName: diff.fileName,
          original: review.original,
          modified: review.modified,
          diff,
          context: review.context ?? [],
        })
      : null;
  const repository = map && context ? prepareRepository(map, review.context ?? [], context) : null;

  const {
    value: envelope,
    model,
    providerCalls,
    retried,
  } = await callStructured(
    {
      system: prompt.system,
      userMessage: prompt.buildUserMessage({
        fileName: diff.fileName,
        language: diff.language,
        original: review.original,
        modified: review.modified,
        diff,
        context,
        repository,
        finding,
      }),
      jsonSchema: prompt.reasoning ? OUTPUT_JSON_SCHEMA_V2 : OUTPUT_JSON_SCHEMA,
    },
    (output) => {
      if (prompt.reasoning) {
        const parsed = modelInvestigationEnvelopeSchemaV2.safeParse(output);
        return parsed.success ? parsed.data : null;
      }
      const parsed = modelInvestigationEnvelopeSchema.safeParse(output);
      return parsed.success ? { ...parsed.data, reasoning: null } : null;
    },
    {
      provider,
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? DEFAULT_REVIEW_TIMEOUT_MS,
      maxAttempts: options.maxAttempts,
      retryBaseDelayMs: options.retryBaseDelayMs,
      onRetry: options.onRetry,
    },
  );

  const verify = createCitationVerifier({
    fileName: diff.fileName,
    originalLines: splitLines(review.original).lines,
    modifiedLines: splitLines(review.modified).lines,
    contextFiles: (context?.promptFiles ?? []).map((file) => ({
      path: file.path,
      lines: file.lines,
      ranges: file.ranges,
    })),
  });
  const evidence: InvestigationEvidence[] = [];
  /** The model's quote number (1-based) → index of the kept quote. */
  const kept = new Map<number, number>();
  let discarded = 0;
  for (const [index, item] of envelope.evidence.entries()) {
    const parsed = modelEvidenceSchema.safeParse(item);
    const citation = parsed.success ? verify(parsed.data.location, parsed.data.quote) : null;
    if (!parsed.success || !citation || evidence.length >= INVESTIGATION_LIMITS.maxEvidence) {
      discarded++;
      continue;
    }
    kept.set(index + 1, evidence.length);
    evidence.push({
      fileName: citation.fileName,
      location: citation.location,
      quote: citation.evidence,
      evidenceVerified: citation.evidenceVerified,
      supports: parsed.data.supports,
      explanation: parsed.data.explanation.trim(),
    });
  }

  let reasoning: InvestigationStep[] | null = null;
  let malformedSteps = 0;
  if (envelope.reasoning) {
    reasoning = [];
    for (const item of envelope.reasoning.slice(0, MAX_STEPS)) {
      const parsed = modelReasoningStepSchema.safeParse(item);
      if (!parsed.success) {
        malformedSteps++;
        continue;
      }
      const number = parsed.data.evidence;
      reasoning.push({
        claim: parsed.data.claim.trim(),
        basis: parsed.data.basis,
        // A step pointing at a discarded or missing quote points at nothing.
        evidence: number === null ? null : (kept.get(number) ?? null),
      });
    }
  }

  const problem = verdictProblem(envelope.verdict, evidence, reasoning, malformedSteps);
  const verdict: InvestigationVerdict = problem ? 'inconclusive' : envelope.verdict;
  const limitations = [BASE_LIMITATION];
  if (problem) {
    limitations.push(
      `The AI said "${envelope.verdict}", but ${problem}, so the verdict is shown as inconclusive.`,
    );
  }
  if (discarded > 0) {
    limitations.push(
      `${discarded} quote(s) were discarded because they were malformed, cited a file that was not sent, or exceeded the limit of ${INVESTIGATION_LIMITS.maxEvidence}.`,
    );
  }
  const unverified = evidence.filter((item) => !item.evidenceVerified).length;
  if (unverified > 0) {
    limitations.push(
      `${unverified} quote(s) could not be matched at the cited lines of the code (or were too short to check). Treat them with extra caution.`,
    );
  }

  const retryNote = retryLimitation(retried);
  if (retryNote) limitations.push(retryNote);

  return {
    findingId: finding.id,
    verdict,
    summary: envelope.summary.trim(),
    evidence,
    reasoning: reasoning ?? [],
    missingContext: cleanNotes(envelope.missingContext),
    requestedFiles: repository
      ? validateRequestedFiles(envelope.requestedFiles, repository).requestedFiles
      : [],
    metadata: {
      modelVerdict: envelope.verdict,
      discardedEvidence: discarded,
      limitations,
      providerCalls,
      provider: provider.name,
      model,
      promptVersion: prompt.version,
      durationMs: Math.max(0, Math.round(now() - startedAt)),
    },
  };
}
