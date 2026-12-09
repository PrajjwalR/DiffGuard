import { SEVERITIES } from '@ai-code-reviewer/shared';
import type {
  ReviewFinding,
  ReviewRequest,
  ReviewResult,
  SeverityCounts,
} from '@ai-code-reviewer/shared';
import type { AiProvider } from '../ai/provider.js';
import { prepareContext } from '../context/prepare-context.js';
import { prepareMultiContext } from '../context/prepare-multi-context.js';
import type { ChangeInput } from '../context/prepare-multi-context.js';
import { computeDiff } from '../diff/compute-diff.js';
import { splitLines } from '../diff/split-lines.js';
import { buildLimitations } from './limitations.js';
import {
  contextReviewOutputJsonSchema,
  modelContextReviewEnvelopeSchema,
  modelRepoReviewEnvelopeSchema,
  modelReviewEnvelopeSchema,
  repoReviewOutputJsonSchema,
  reviewOutputJsonSchema,
} from './model-output.js';
import { normalizeFindings } from './normalize-findings.js';
import {
  CURRENT_CONTEXT_REVIEW_PROMPT,
  CURRENT_REPO_REVIEW_PROMPT,
  CURRENT_REVIEW_PROMPT,
} from './prompts/index.js';
import type { ContextReviewPrompt, RepoReviewPrompt, ReviewPrompt } from './prompts/index.js';
import { reviewMultiPromptV1 } from './prompts/review-multi-v1.js';
import { SECURITY_FOCUS_VERSION, withSecurityFocus } from './prompts/security-focus.js';
import type { MultiReviewPrompt } from './prompts/review-multi-v1.js';
import { prepareRepository, validateRequestedFiles } from './repository.js';
import { ReviewError } from './review-error.js';
import { callStructured, retryLimitation } from './structured-call.js';
import type { RetryEvent } from './structured-call.js';

export interface ReviewChangeOptions {
  /** `null` when no provider is configured: unchanged input still succeeds, anything else fails. */
  provider: AiProvider | null;
  /** Cancels the review, e.g. when the client disconnects. */
  signal?: AbortSignal | undefined;
  /** Total time budget across all attempts. */
  timeoutMs?: number | undefined;
  /** Provider calls allowed in total, retries included (1 = no automatic retry; at most 2). */
  maxAttempts?: number;
  /** Backoff base before a transient retry (tests pass 0). */
  retryBaseDelayMs?: number | undefined;
  /** Told before an automatic retry (for content-free server logs). */
  onRetry?: ((event: RetryEvent) => void) | undefined;
  prompt?: ReviewPrompt;
  /** Prompt for requests that include context files. */
  contextPrompt?: ContextReviewPrompt;
  /** Prompt for repository-mode requests. */
  repoPrompt?: RepoReviewPrompt;
  /** Prompt for reviews of several changed files (Stage 8.3). */
  multiPrompt?: MultiReviewPrompt;
  /** Injectable clock for deterministic durations in tests. */
  now?: () => number;
}

export const DEFAULT_REVIEW_TIMEOUT_MS = 180_000;

const OUTPUT_JSON_SCHEMA = reviewOutputJsonSchema();
const CONTEXT_OUTPUT_JSON_SCHEMA = contextReviewOutputJsonSchema();
const REPO_OUTPUT_JSON_SCHEMA = repoReviewOutputJsonSchema();
/** Cap on AI-reported knowledge gaps shown to the user. */
const MAX_MISSING_CONTEXT_NOTES = 10;

/** The parts of either model output shape that the rest of the pipeline needs. */
interface Envelope {
  overallAssessment: string;
  majorRisk: string | null;
  findings: unknown[];
  missingContext: unknown[];
  requestedFiles: unknown[];
}

type OutputMode = 'diff' | 'context' | 'repository';

function parseEnvelope(output: unknown, mode: OutputMode): Envelope | null {
  if (mode === 'repository') {
    const parsed = modelRepoReviewEnvelopeSchema.safeParse(output);
    return parsed.success ? parsed.data : null;
  }
  if (mode === 'context') {
    const parsed = modelContextReviewEnvelopeSchema.safeParse(output);
    return parsed.success ? { ...parsed.data, requestedFiles: [] } : null;
  }
  const parsed = modelReviewEnvelopeSchema.safeParse(output);
  return parsed.success ? { ...parsed.data, missingContext: [], requestedFiles: [] } : null;
}

function cleanNotes(notes: readonly unknown[]): string[] {
  const unique = new Set(
    notes.flatMap((note) => (typeof note === 'string' && note.trim() ? [note.trim()] : [])),
  );
  return [...unique].slice(0, MAX_MISSING_CONTEXT_NOTES);
}

function countBySeverity(findings: readonly ReviewFinding[]): SeverityCounts {
  const counts = Object.fromEntries(SEVERITIES.map((severity) => [severity, 0])) as SeverityCounts;
  for (const finding of findings) counts[finding.severity]++;
  return counts;
}

/**
 * Runs an AI review of one file change, optionally with user-supplied context files
 * and, in repository mode, a repository map:
 * diff → (skip if unchanged) → prepare context → prompt → provider → validate → normalize.
 * Without context files or a map the Phase 2 diff-only path runs unchanged.
 * Input is assumed to be validated against `reviewRequestSchema`.
 * Throws `ReviewError` for every expected failure.
 */
export async function reviewChange(
  input: ReviewRequest,
  options: ReviewChangeOptions,
): Promise<ReviewResult> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const prompt = options.prompt ?? CURRENT_REVIEW_PROMPT;
  const diff = computeDiff(input);
  const fileName = diff.fileName;
  const repositoryMap = input.mode === 'repository' ? (input.repository ?? null) : null;
  // Multi-file (Stage 8.3): every changed file, the Step 1 file first; unchanged ones are not sent.
  const additional = input.additionalChanges ?? [];
  const multi = additional.length > 0;
  const changes: ChangeInput[] = [
    { fileName: fileName ?? '', original: input.original, modified: input.modified, diff },
    ...additional.map((change) => ({
      fileName: change.fileName,
      original: change.original,
      modified: change.modified,
      diff: computeDiff({
        original: change.original,
        modified: change.modified,
        fileName: change.fileName,
      }),
    })),
  ];
  const reviewed = changes.filter((change) => change.diff.hasChanges);
  const context = multi
    ? prepareMultiContext(reviewed.length > 0 ? reviewed : changes, input.context ?? [])
    : repositoryMap || (input.context && input.context.length > 0)
      ? prepareContext({
          fileName,
          original: input.original,
          modified: input.modified,
          diff,
          context: input.context ?? [],
        })
      : null;
  const repository =
    repositoryMap && context
      ? prepareRepository(repositoryMap, input.context ?? [], context)
      : null;
  const scope = repository ? 'repository' : context ? 'with_context' : 'diff_only';
  // Without a map and with no related file left after preparation, the diff-only prompt is used.
  const outputMode: OutputMode = repository
    ? 'repository'
    : multi || (context !== null && context.promptFiles.length > 0)
      ? 'context'
      : 'diff';
  const contextMode = outputMode !== 'diff';
  const changeList = multi
    ? changes.map((change) => ({
        fileName: change.fileName,
        language: change.diff.language,
        additions: change.diff.stats.additions,
        deletions: change.diff.stats.deletions,
        hasChanges: change.diff.hasChanges,
      }))
    : [];

  if (reviewed.length === 0) {
    return {
      status: 'no_changes',
      summary: {
        overallAssessment:
          'The two versions have no line differences, so there was nothing to review. No AI request was made.',
        majorRisk: null,
        totalFindings: 0,
        bySeverity: countBySeverity([]),
        missingContext: [],
        requestedFiles: [],
      },
      findings: [],
      metadata: {
        fileName,
        language: diff.language,
        scope,
        context: context?.summary ?? null,
        repository: repository?.summary ?? null,
        focus: input.focus ?? 'general',
        changes: changeList,
        analysisComplete: true,
        discardedFindings: 0,
        limitations: [],
        providerCalls: 0,
        provider: null,
        model: null,
        promptVersion: null,
        durationMs: Math.max(0, Math.round(now() - startedAt)),
      },
    };
  }

  const provider = options.provider;
  if (!provider) {
    throw new ReviewError(
      'PROVIDER_NOT_CONFIGURED',
      'AI review is not configured on the server. Set the API key for the configured provider (see apps/api/.env.example) and restart the API.',
    );
  }

  const contextPrompt = options.contextPrompt ?? CURRENT_CONTEXT_REVIEW_PROMPT;
  const repoPrompt = options.repoPrompt ?? CURRENT_REPO_REVIEW_PROMPT;
  const promptInput = {
    fileName,
    language: diff.language,
    original: input.original,
    modified: input.modified,
    diff,
  };
  const multiPrompt = options.multiPrompt ?? reviewMultiPromptV1;
  const base =
    multi && context
      ? {
          system: multiPrompt.system,
          userMessage: multiPrompt.buildUserMessage({
            changes: reviewed.map((change) => ({ ...change, language: change.diff.language })),
            context,
            repository,
          }),
          promptVersion: multiPrompt.version,
          jsonSchema: repository ? REPO_OUTPUT_JSON_SCHEMA : CONTEXT_OUTPUT_JSON_SCHEMA,
        }
      : outputMode === 'repository' && context && repository
        ? {
            system: repoPrompt.system,
            userMessage: repoPrompt.buildUserMessage({ ...promptInput, context, repository }),
            promptVersion: repoPrompt.version,
            jsonSchema: REPO_OUTPUT_JSON_SCHEMA,
          }
        : outputMode === 'context' && context
          ? {
              system: contextPrompt.system,
              userMessage: contextPrompt.buildUserMessage({ ...promptInput, context }),
              promptVersion: contextPrompt.version,
              jsonSchema: CONTEXT_OUTPUT_JSON_SCHEMA,
            }
          : {
              system: prompt.system,
              userMessage: prompt.buildUserMessage(promptInput),
              promptVersion: prompt.version,
              jsonSchema: OUTPUT_JSON_SCHEMA,
            };

  const focus = input.focus ?? 'general';
  const { userMessage, jsonSchema } = base;
  const system = focus === 'security' ? withSecurityFocus(base.system) : base.system;
  const promptVersion =
    focus === 'security' ? `${base.promptVersion}+${SECURITY_FOCUS_VERSION}` : base.promptVersion;

  const {
    value: envelope,
    model,
    providerCalls,
    retried,
  } = await callStructured(
    { system, userMessage, jsonSchema },
    (output) => parseEnvelope(output, outputMode),
    {
      provider,
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? DEFAULT_REVIEW_TIMEOUT_MS,
      maxAttempts: options.maxAttempts,
      retryBaseDelayMs: options.retryBaseDelayMs,
      onRetry: options.onRetry,
    },
  );
  const retryNote = retryLimitation(retried);

  const [first] = reviewed;
  const { findings, discarded, droppedRelated } = normalizeFindings(envelope.findings, {
    fileName: multi && first ? first.fileName : fileName,
    originalLines: splitLines(multi && first ? first.original : input.original).lines,
    modifiedLines: splitLines(multi && first ? first.modified : input.modified).lines,
    ...(multi
      ? {
          changedFiles: reviewed.map((change) => ({
            fileName: change.fileName,
            originalLines: splitLines(change.original).lines,
            modifiedLines: splitLines(change.modified).lines,
          })),
        }
      : {}),
    ...(contextMode && context
      ? {
          contextFiles: context.promptFiles.map((file) => ({
            path: file.path,
            lines: file.lines,
            ranges: file.ranges,
          })),
        }
      : {}),
  });

  const requested = repository
    ? validateRequestedFiles(envelope.requestedFiles, repository)
    : { requestedFiles: [], dropped: 0 };

  return {
    status: 'completed',
    summary: {
      overallAssessment: envelope.overallAssessment.trim(),
      majorRisk: envelope.majorRisk?.trim() || null,
      totalFindings: findings.length,
      bySeverity: countBySeverity(findings),
      missingContext: cleanNotes(envelope.missingContext),
      requestedFiles: requested.requestedFiles,
    },
    findings,
    metadata: {
      fileName,
      language: diff.language,
      scope,
      context: context?.summary ?? null,
      repository: repository?.summary ?? null,
      focus,
      changes: changeList,
      analysisComplete: discarded === 0,
      discardedFindings: discarded,
      limitations: buildLimitations({
        diff,
        findings,
        discarded,
        droppedRelated,
        context: context?.summary ?? null,
        repository: repository?.summary ?? null,
        changes: changeList,
        focus,
      }).concat(retryNote ? [retryNote] : []),
      providerCalls,
      provider: provider.name,
      model,
      promptVersion,
      durationMs: Math.max(0, Math.round(now() - startedAt)),
    },
  };
}
