import type { z } from 'zod';
import { ApiError } from './errors.js';

/**
 * Validates untrusted request data against a Zod schema. On failure throws a
 * 400 `VALIDATION_ERROR` listing each problem as `path: message`.
 */
export function parseRequest<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (result.success) return result.data;

  const details = result.error.issues
    .map((issue) => {
      const path = issue.path.map(String).join('.');
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join('; ');
  throw new ApiError(400, 'VALIDATION_ERROR', `Invalid request. ${details}`);
}
