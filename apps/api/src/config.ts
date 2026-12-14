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

/** The Vercel function's `maxDuration` is 300 s; a review must finish well before that. */
export const VERCEL_MAX_AI_TIMEOUT_MS = 270_000;

/** Provider endpoint overrides, for tests with a local fake provider or a corporate proxy. */
const PROVIDER_BASE_URL_VARIABLES = [
  'GEMINI_BASE_URL',
  'ANTHROPIC_BASE_URL',
  'OPENAI_BASE_URL',
  'OPENROUTER_BASE_URL',
  'DEEPSEEK_BASE_URL',
  'XAI_BASE_URL',
  'MISTRAL_BASE_URL',
  'GROQ_BASE_URL',
  'TOGETHER_BASE_URL',
  'FIREWORKS_BASE_URL',
] as const;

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
    /**
     * AI provider used for reviews with a server key, and the provider suggested first when
     * users bring their own keys (users can choose any of the ten; ADR-063).
     */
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

    /** Requests per client IP per minute (ADR-058), in memory on each instance. */
    RATE_LIMIT_PER_MINUTE: positiveInt(300, 100_000),
    /** AI requests per signed-in user (per IP without accounts), per minute and per UTC day (ADR-061). */
    RATE_LIMIT_AI_PER_MINUTE: positiveInt(20, 10_000),
    RATE_LIMIT_AI_PER_DAY: positiveInt(200, 1_000_000),
    /**
     * Optional shared store for the AI limits (Upstash Redis REST, free tier available). Unset:
     * counted in memory per instance. Set both or neither.
     */
    UPSTASH_REDIS_REST_URL: optionalString.pipe(z.url({ protocol: /^https$/ }).optional()),
    UPSTASH_REDIS_REST_TOKEN: optionalString,

    /**
     * Firebase Authentication (ADR-060). Set: every API route except health needs a valid
     * Firebase ID token for this project. Unset: no accounts (local development only).
     */
    FIREBASE_PROJECT_ID: optionalString.pipe(
      z
        .string()
        .regex(/^[a-z0-9-]{4,40}$/, 'must be a Firebase project ID')
        .optional(),
    ),
    /** The Firebase auth domain, added to the CSP when this server hosts the web app. */
    FIREBASE_AUTH_DOMAIN: optionalString,
    /** `host:port` of the Firebase Auth Emulator: accepts its unsigned tokens. Development only. */
    FIREBASE_AUTH_EMULATOR_HOST: optionalString,
    /** Set by Vercel on its build and runtime (ADR-062). */
    VERCEL: optionalString,
    /** AI calls running at once across all clients; more are refused with 503. */
    MAX_CONCURRENT_AI: positiveInt(8, 1_000),

    /** Provider endpoints, for tests with a local fake provider or a corporate proxy. */
    GEMINI_BASE_URL: optionalString,
    ANTHROPIC_BASE_URL: optionalString,
    OPENAI_BASE_URL: optionalString,
    OPENROUTER_BASE_URL: optionalString,
    DEEPSEEK_BASE_URL: optionalString,
    XAI_BASE_URL: optionalString,
    MISTRAL_BASE_URL: optionalString,
    GROQ_BASE_URL: optionalString,
    TOGETHER_BASE_URL: optionalString,
    FIREWORKS_BASE_URL: optionalString,
  })
  .superRefine((config, ctx) => {
    if (Boolean(config.UPSTASH_REDIS_REST_URL) !== Boolean(config.UPSTASH_REDIS_REST_TOKEN)) {
      ctx.addIssue({
        code: 'custom',
        path: ['UPSTASH_REDIS_REST_TOKEN'],
        message: 'set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN together',
      });
    }
    if (config.FIREBASE_AUTH_EMULATOR_HOST && !config.FIREBASE_PROJECT_ID) {
      ctx.addIssue({
        code: 'custom',
        path: ['FIREBASE_PROJECT_ID'],
        message: 'is required with FIREBASE_AUTH_EMULATOR_HOST',
      });
    }
    // Vercel is public by definition: accounts, user keys, and real token signatures only.
    if (config.VERCEL) {
      if (!config.FIREBASE_PROJECT_ID) {
        ctx.addIssue({
          code: 'custom',
          path: ['FIREBASE_PROJECT_ID'],
          message: 'is required on Vercel (every API call needs a signed-in user)',
        });
      }
      if (config.FIREBASE_AUTH_EMULATOR_HOST) {
        ctx.addIssue({
          code: 'custom',
          path: ['FIREBASE_AUTH_EMULATOR_HOST'],
          message: 'must be unset on Vercel (emulator tokens are unsigned)',
        });
      }
      if (config.AI_KEY_SOURCE !== 'user') {
        ctx.addIssue({
          code: 'custom',
          path: ['AI_KEY_SOURCE'],
          message: 'must be "user" on Vercel (Bring Your Own Key)',
        });
      }
      // A provider endpoint override would send every user's key to another host (ADR-063).
      for (const name of PROVIDER_BASE_URL_VARIABLES) {
        if (config[name]) {
          ctx.addIssue({
            code: 'custom',
            path: [name],
            message:
              "must be unset on Vercel (it would redirect users' keys; tests and proxies only)",
          });
        }
      }
      if (config.AI_REVIEW_TIMEOUT_MS > VERCEL_MAX_AI_TIMEOUT_MS) {
        ctx.addIssue({
          code: 'custom',
          path: ['AI_REVIEW_TIMEOUT_MS'],
          message: `must be at most ${VERCEL_MAX_AI_TIMEOUT_MS} on Vercel (the function stops at 300 s)`,
        });
      }
    }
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
