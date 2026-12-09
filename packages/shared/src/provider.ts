import { z } from 'zod';

/**
 * Bring Your Own Key (ADR-057): the providers a user can bring a key for, and
 * the request headers that carry it. Keys travel only in these headers, never
 * in a URL or request body.
 */
export const USER_PROVIDERS = ['gemini', 'anthropic'] as const;
export const userProviderSchema = z.enum(USER_PROVIDERS);
export type UserProvider = z.infer<typeof userProviderSchema>;

export const AI_KEY_HEADERS = {
  provider: 'x-ai-provider',
  apiKey: 'x-ai-api-key',
  model: 'x-ai-model',
} as const;

export const PROVIDER_LABEL: Readonly<Record<UserProvider, string>> = {
  gemini: 'Google Gemini',
  anthropic: 'Anthropic Claude',
};

export const providerModelSchema = z.strictObject({
  id: z.string().min(1).max(100),
  label: z.string().min(1).max(200),
});
export type ProviderModel = z.infer<typeof providerModelSchema>;

/** Body of `POST /api/provider/check`: the key works, and these models can be chosen. */
export const providerCheckResponseSchema = z.strictObject({
  provider: userProviderSchema,
  models: z.array(providerModelSchema).max(100),
});
export type ProviderCheckResponse = z.infer<typeof providerCheckResponseSchema>;
