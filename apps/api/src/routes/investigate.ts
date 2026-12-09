import { investigateRequestSchema } from '@ai-code-reviewer/shared';
import type { InvestigationResult } from '@ai-code-reviewer/shared';
import { investigateFinding } from '@ai-code-reviewer/review-engine';
import type { FastifyInstance } from 'fastify';
import { parseRequest } from '../validation.js';
import { abortOnDisconnect, REVIEW_BODY_LIMIT_BYTES, retryOptions, toApiError } from './review.js';
import type { ReviewRouteOptions } from './review.js';

/**
 * Investigates one finding of a review (Phase 5): one AI call, only when the
 * user clicks Investigate. Same validation, limits, and failure policy as a review.
 */
export function registerInvestigateRoutes(app: FastifyInstance, options: ReviewRouteOptions): void {
  app.post(
    '/api/investigate',
    { bodyLimit: REVIEW_BODY_LIMIT_BYTES },
    async (request, reply): Promise<InvestigationResult> => {
      const input = parseRequest(investigateRequestSchema, request.body);
      const controller = new AbortController();
      const release = abortOnDisconnect(reply, controller);
      try {
        const result = await investigateFinding(input, {
          provider: options.resolveProvider(request),
          signal: controller.signal,
          timeoutMs: options.timeoutMs,
          ...retryOptions(request, options),
        });
        // Metadata only: never log submitted code, the finding, or model output.
        request.log.info(
          {
            investigation: {
              verdict: result.verdict,
              modelVerdict: result.metadata.modelVerdict,
              evidence: result.evidence.length,
              discarded: result.metadata.discardedEvidence,
              requestedFiles: result.requestedFiles.length,
              model: result.metadata.model,
              promptVersion: result.metadata.promptVersion,
              providerCalls: result.metadata.providerCalls,
              durationMs: result.metadata.durationMs,
            },
          },
          'Investigation completed',
        );
        return result;
      } catch (error) {
        throw toApiError(error, options.keySource);
      } finally {
        release();
      }
    },
  );
}
