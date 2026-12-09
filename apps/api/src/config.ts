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

const configSchema = z.object({
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  /** AI provider used for reviews. */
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
