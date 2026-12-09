import { z } from 'zod';

/** Treats `KEY=` (empty) the same as an unset variable. */
const optionalString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().min(1).optional(),
);

const booleanFlag = z
  .enum(['true', 'false'])
  .default('true')
  .transform((value) => value === 'true');

/** Comma-separated list, empty entries dropped. */
const csvList = z.preprocess(
  (value) =>
    typeof value === 'string'
      ? value
          .split(',')
          .map((item) => item.trim())
          .filter((item) => item !== '')
      : [],
  z.array(z.string().min(1)),
);

const positiveInt = (fallback: number, max: number) =>
  z.coerce.number().int().min(1).max(max).default(fallback);

const configSchema = z
  .object({
    HOST: z.string().min(1).default('127.0.0.1'),
    /**
     * Host names accepted besides loopback (ADR-056), e.g. the public domain. Requests with any
     * other `Host` are refused (DNS-rebinding and host-header protection).
     */
    ALLOWED_HOSTS: csvList,
    /** Behind a TLS-terminating reverse proxy: trust its `X-Forwarded-*` headers for client IPs. */
    TRUST_PROXY: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    /** Serve the built web app (`apps/web/dist`) from the API: one origin, no CORS (ADR-058). */
    WEB_DIST_DIR: optionalString,
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    /**
     * Whose API key pays for AI calls (ADR-057):
     *  - server: the key in this environment (local use, evaluation runs);
     *  - user: Bring Your Own Key; each request carries the user's key, used once and never stored.
     */
    AI_KEY_SOURCE: z.enum(['server', 'user']).default('server'),
    /** AI provider used for reviews (server keys), or the provider suggested first (user keys). */
    AI_PROVIDER: z.enum(['anthropic', 'gemini']).default('anthropic'),
    /** Without the selected provider's key the API still runs; only `POST /api/review` reports it is not configured. */
    ANTHROPIC_API_KEY: optionalString,
    GEMINI_API_KEY: optionalString,
    /** Unset means the provider's default model (see `DEFAULT_REVIEW_MODELS`). */
    AI_REVIEW_MODEL: optionalString,
    /** Anthropic only. */
    AI_REVIEW_EFFORT: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('high'),
    /** Total time budget for one review, including the single retry. */
    AI_REVIEW_TIMEOUT_MS: z.coerce.number().int().min(10_000).max(600_000).default(180_000),
    AI_REVIEW_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(1024).max(128_000).default(32_000),
    /** Let the provider retry a refused request on a fallback model (Anthropic server-side fallback). */
    AI_REVIEW_REFUSAL_FALLBACK: booleanFlag,

    /** Abuse limits per client IP (ADR-058). AI routes have their own, lower limit. */
    RATE_LIMIT_PER_MINUTE: positiveInt(300, 100_000),
    RATE_LIMIT_AI_PER_MINUTE: positiveInt(20, 10_000),
    /** AI calls running at once across all clients; more are refused with 503. */
    MAX_CONCURRENT_AI: positiveInt(8, 1_000),

    /** Provider endpoints, for tests with a local fake provider or a corporate proxy. */
    GEMINI_BASE_URL: optionalString,
    ANTHROPIC_BASE_URL: optionalString,
  })
  .superRefine((config, ctx) => {
    // A public BYOK server must never spend the operator's own key by accident.
    if (config.AI_KEY_SOURCE === 'user') {
      for (const name of ['ANTHROPIC_API_KEY', 'GEMINI_API_KEY'] as const) {
        if (config[name]) {
          ctx.addIssue({
            code: 'custom',
            path: [name],
            message: 'must be unset when AI_KEY_SOURCE=user (users bring their own keys)',
          });
        }
      }
    }
  });

export type AppConfig = z.infer<typeof configSchema>;

export const DEFAULT_REVIEW_MODELS: Record<AppConfig['AI_PROVIDER'], string> = {
  anthropic: 'claude-opus-5-5',
  gemini: 'gemini-4-hydrogen',
};

/**
 * Parses configuration from environment variables. Throws with a readable
 * message listing every invalid variable, so misconfiguration fails at boot
 * instead of surfacing later as odd runtime behaviour.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid environment configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
