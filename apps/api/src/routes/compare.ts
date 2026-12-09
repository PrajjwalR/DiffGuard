import { compareRequestSchema } from '@ai-code-reviewer/shared';
import type { DiffResult } from '@ai-code-reviewer/shared';
import { computeDiff } from '@ai-code-reviewer/review-engine';
import type { FastifyInstance } from 'fastify';
import { parseRequest } from '../validation.js';

/**
 * Raw body cap for this route. Zod enforces the real per-version character
 * limits; this only needs to allow for multi-byte UTF-8 and JSON escaping of
 * two maximum-size versions while rejecting absurd payloads before parsing.
 */
const COMPARE_BODY_LIMIT_BYTES = 4 * 1024 * 1024;

export function registerCompareRoutes(app: FastifyInstance): void {
  app.post('/api/compare', { bodyLimit: COMPARE_BODY_LIMIT_BYTES }, (request): DiffResult => {
    const input = parseRequest(compareRequestSchema, request.body);
    return computeDiff(input);
  });
}
