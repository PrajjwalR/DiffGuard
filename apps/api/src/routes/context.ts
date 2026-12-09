import { reviewRequestSchema } from '@ai-code-reviewer/shared';
import type { ContextSummary } from '@ai-code-reviewer/shared';
import { prepareContextSummary } from '@ai-code-reviewer/review-engine';
import type { FastifyInstance } from 'fastify';
import { parseRequest } from '../validation.js';
import { REVIEW_BODY_LIMIT_BYTES } from './review.js';

/**
 * Shows what a review would include, without calling any AI provider: the
 * context builder's relationships and inclusion decisions. Free and
 * deterministic, so the UI can call it whenever the user asks to check context.
 */
export function registerContextRoutes(app: FastifyInstance): void {
  app.post(
    '/api/context/prepare',
    { bodyLimit: REVIEW_BODY_LIMIT_BYTES },
    (request): ContextSummary => {
      const input = parseRequest(reviewRequestSchema, request.body);
      const summary = prepareContextSummary(input);
      // Counts only: never log paths or code.
      request.log.info(
        {
          context: {
            supplied: summary.totals.suppliedFiles,
            included: summary.totals.includedFiles,
            mapEntries: input.repository?.entries.length ?? 0,
          },
        },
        'Context prepared',
      );
      return summary;
    },
  );
}
