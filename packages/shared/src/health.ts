import { z } from 'zod';

/** Response body of `GET /api/health`. */
export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.string().min(1),
  uptimeSeconds: z.number().nonnegative(),
  timestamp: z.iso.datetime(),
  /**
   * The AI review provider configured on the server (never any credential).
   * Optional so older servers and clients stay compatible.
   */
  ai: z
    .strictObject({
      provider: z.string().min(1),
      model: z.string().min(1),
      /** `false` when the provider's API key is missing: reviews will report "not configured". */
      configured: z.boolean(),
      /**
       * Whose key pays (ADR-057): `server` (configured on the server) or `user` (each user
       * brings their own; `provider` and `model` are then only the suggested defaults).
       */
      keySource: z.enum(['server', 'user']).optional(),
    })
    .optional(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
