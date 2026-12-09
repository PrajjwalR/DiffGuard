import { z } from 'zod';

/**
 * Every non-2xx API response uses this body shape, so clients can handle
 * failures uniformly without inspecting each endpoint's quirks.
 */
export const apiErrorResponseSchema = z.object({
  error: z.object({
    /** Stable, machine-readable identifier, e.g. `NOT_FOUND`. */
    code: z.string().min(1),
    /** Human-readable explanation. Never contains stack traces or secrets. */
    message: z.string(),
    /** `true` when retrying the same request later may succeed (e.g. rate limits, timeouts). */
    retryable: z.boolean().optional(),
  }),
});

export type ApiErrorResponse = z.infer<typeof apiErrorResponseSchema>;
