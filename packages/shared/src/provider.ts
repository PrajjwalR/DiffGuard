import { z } from 'zod';

/**
 * Bring Your Own Key (ADR-057, ADR-063): the providers a user can bring a key
 * for, and the request headers that carry it. Keys travel only in these
 * headers, never in a URL or request body.
 */
export const USER_PROVIDERS = [
  'openai',
  'anthropic',
  'gemini',
  'openrouter',
  'deepseek',
  'xai',
  'mistral',
  'groq',
  'together',
  'fireworks',
] as const;
export const userProviderSchema = z.enum(USER_PROVIDERS);
export type UserProvider = z.infer<typeof userProviderSchema>;

export const AI_KEY_HEADERS = {
  provider: 'x-ai-provider',
  apiKey: 'x-ai-api-key',
  model: 'x-ai-model',
} as const;

export const PROVIDER_LABEL: Readonly<Record<UserProvider, string>> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic Claude',
  gemini: 'Google Gemini',
  openrouter: 'OpenRouter',
  deepseek: 'DeepSeek',
  xai: 'xAI Grok',
  mistral: 'Mistral AI',
  groq: 'Groq',
  together: 'Together AI',
  fireworks: 'Fireworks AI',
};

/**
 * A model ID as providers spell them: path-like segments (`accounts/x/models/y`,
 * `meta-llama/Llama-4`), each starting with a letter or digit, so `..` can never
 * be a segment. Shared so the browser rejects a custom ID the API would reject.
 */
export const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:-]*)*$/;
export const MODEL_ID_MAX_LENGTH = 200;

/** At most this many models are offered for one key (OpenRouter lists hundreds). */
export const MAX_PROVIDER_MODELS = 400;

export const providerModelSchema = z.strictObject({
  id: z.string().min(1).max(MODEL_ID_MAX_LENGTH).regex(MODEL_ID_PATTERN),
  label: z.string().min(1).max(200),
  /** Input context window in tokens, when the provider reports it. */
  contextWindow: z.number().int().positive().optional(),
});
export type ProviderModel = z.infer<typeof providerModelSchema>;

/** Body of `POST /api/provider/check`: the key works, and these models can be chosen. */
export const providerCheckResponseSchema = z.strictObject({
  provider: userProviderSchema,
  models: z.array(providerModelSchema).max(MAX_PROVIDER_MODELS),
});
export type ProviderCheckResponse = z.infer<typeof providerCheckResponseSchema>;
