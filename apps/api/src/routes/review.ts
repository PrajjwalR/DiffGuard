import { reviewRequestSchema } from '@ai-code-reviewer/shared';
import type { ReviewResult } from '@ai-code-reviewer/shared';
import { ReviewError, reviewChange } from '@ai-code-reviewer/review-engine';
import type { AiProvider, RetryEvent, ReviewErrorCode } from '@ai-code-reviewer/review-engine';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiError } from '../errors.js';
import { parseRequest } from '../validation.js';

export interface ReviewRouteOptions {
  /** `null` when no provider is configured. */
  provider: AiProvider | null;
  timeoutMs?: number | undefined;
  /** Backoff base before an automatic retry; tests pass 0. */
  retryBaseDelayMs?: number | undefined;
}

/**
 * Request header that turns automatic retries off for this request, so it
 * makes exactly one provider call. Used by the evaluation runner, whose budget
 * counts calls (ADR-019). It can only reduce calls, never add any.
 */
export const AUTO_RETRY_HEADER = 'x-ai-auto-retry';

/** Retry settings for one request, and a content-free log line for each retry. */
export function retryOptions(request: FastifyRequest, options: ReviewRouteOptions) {
  const off = String(request.headers[AUTO_RETRY_HEADER] ?? '').toLowerCase() === 'off';
  return {
    ...(off ? { maxAttempts: 1 } : {}),
    retryBaseDelayMs: options.retryBaseDelayMs,
    onRetry: (event: RetryEvent) => {
      request.log.warn({ retry: event }, 'Retrying the AI call once');
    },
  };
}

/**
 * Raw body cap for review requests. Zod enforces the real limits (60k chars per
 * version, 150k chars of context); this allows for multi-byte UTF-8 and JSON
 * escaping while rejecting absurd payloads before parsing.
 */
export const REVIEW_BODY_LIMIT_BYTES = 2 * 1024 * 1024;

/** Public error code: kept stable for clients, so it differs from the engine's name here. */
const PUBLIC_CODE: Partial<Record<ReviewErrorCode, string>> = {
  PROVIDER_NOT_CONFIGURED: 'AI_REVIEW_NOT_CONFIGURED',
};

const HTTP_STATUS: Readonly<Record<ReviewErrorCode, number>> = {
  PROVIDER_NOT_CONFIGURED: 503,
  PROVIDER_AUTH_FAILED: 502,
  RATE_LIMITED: 429,
  PROVIDER_UNAVAILABLE: 503,
  TIMEOUT: 504,
  ABORTED: 503,
  MODEL_REFUSED: 422,
  OUTPUT_TRUNCATED: 502,
  PROVIDER_REQUEST_REJECTED: 502,
  INVALID_MODEL_OUTPUT: 502,
};

/** Maps engine failures to the public API error; anything else stays an internal error. */
export function toApiError(error: unknown): unknown {
  if (!(error instanceof ReviewError)) return error;
  return new ApiError(
    HTTP_STATUS[error.code],
    PUBLIC_CODE[error.code] ?? error.code,
    error.message,
    {
      retryable: error.retryable,
      cause: error,
    },
  );
}

/** Aborts `controller` if the client disconnects before the reply is sent; returns a cleanup. */
export function abortOnDisconnect(reply: FastifyReply, controller: AbortController): () => void {
  const onClose = () => {
    if (!reply.raw.writableFinished) controller.abort();
  };
  reply.raw.on('close', onClose);
  return () => {
    reply.raw.off('close', onClose);
  };
}

export function registerReviewRoutes(app: FastifyInstance, options: ReviewRouteOptions): void {
  app.post(
    '/api/review',
    { bodyLimit: REVIEW_BODY_LIMIT_BYTES },
    async (request, reply): Promise<ReviewResult> => {
      const input = parseRequest(reviewRequestSchema, request.body);

      // Stop paying for a review nobody will read: abort if the client disconnects.
      const controller = new AbortController();
      const release = abortOnDisconnect(reply, controller);

      try {
        const result = await reviewChange(input, {
          provider: options.provider,
          signal: controller.signal,
          timeoutMs: options.timeoutMs,
          ...retryOptions(request, options),
        });
        // Metadata only: never log submitted code or model output.
        request.log.info(
          {
            review: {
              status: result.status,
              scope: result.metadata.scope,
              contextFiles: result.metadata.context?.totals.includedFiles ?? 0,
              mapEntries: result.metadata.repository?.entries ?? 0,
              changedFiles: Math.max(1, result.metadata.changes.length),
              requestedFiles: result.summary.requestedFiles.length,
              findings: result.summary.totalFindings,
              discarded: result.metadata.discardedFindings,
              model: result.metadata.model,
              promptVersion: result.metadata.promptVersion,
              providerCalls: result.metadata.providerCalls,
              durationMs: result.metadata.durationMs,
            },
          },
          'Review completed',
        );
        return result;
      } catch (error) {
        throw toApiError(error);
      } finally {
        release();
      }
    },
  );
}
