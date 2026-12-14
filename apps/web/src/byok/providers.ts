import { MODEL_ID_MAX_LENGTH, MODEL_ID_PATTERN } from '@ai-code-reviewer/shared';
import type { ProviderModel, UserProvider } from '@ai-code-reviewer/shared';

/** What the key settings show for each provider (ADR-063). Labels come from `PROVIDER_LABEL`. */
export interface ProviderDisplay {
  /** Two-letter monogram for the provider icon (no third-party logos). */
  monogram: string;
  /** One line under the name. */
  tagline: string;
  /** Where the provider's users create an API key. */
  keyPage: string;
  /** Preselected after a key check when the server suggests nothing: a capable, affordable model. */
  preferred: RegExp;
  /** Something the user should know before choosing this provider. */
  note?: string;
}

export const PROVIDER_DISPLAY: Readonly<Record<UserProvider, ProviderDisplay>> = {
  openai: {
    monogram: 'OA',
    tagline: 'GPT and o-series models',
    keyPage: 'https://platform.openai.com/api-keys',
    preferred: /^gpt-[5-9](\.\d+)?-mini$|^gpt-4\.1-mini$|^gpt-4o-mini$/,
  },
  anthropic: {
    monogram: 'An',
    tagline: 'Claude models',
    keyPage: 'https://console.anthropic.com/settings/keys',
    preferred: /sonnet/,
  },
  gemini: {
    monogram: 'Ge',
    tagline: 'Gemini models, free tier available',
    keyPage: 'https://aistudio.google.com/apikey',
    preferred: /flash/,
  },
  openrouter: {
    monogram: 'OR',
    tagline: 'Many providers behind one key',
    keyPage: 'https://openrouter.ai/settings/keys',
    preferred: /sonnet|gpt-[5-9]|gemini.*flash/,
    note: 'Only models that support structured output are listed. OpenRouter routes each request to an upstream provider that honours it.',
  },
  deepseek: {
    monogram: 'DS',
    tagline: 'DeepSeek chat and reasoner',
    keyPage: 'https://platform.deepseek.com/api_keys',
    preferred: /chat/,
    note: 'DeepSeek offers JSON mode without schema enforcement; DiffGuard checks every answer against the review format.',
  },
  xai: {
    monogram: 'xA',
    tagline: 'Grok models',
    keyPage: 'https://console.x.ai',
    preferred: /mini|fast/,
  },
  mistral: {
    monogram: 'Mi',
    tagline: 'Mistral and Codestral models',
    keyPage: 'https://console.mistral.ai/api-keys',
    preferred: /^mistral-medium-latest$|^mistral-large-latest$/,
  },
  groq: {
    monogram: 'Gq',
    tagline: 'Open models on fast hardware',
    keyPage: 'https://console.groq.com/keys',
    preferred: /gpt-oss-120b|llama-3\.3-70b/,
    note: 'Groq answers in JSON mode and allows up to 8K output tokens; very large reviews can be cut off.',
  },
  together: {
    monogram: 'To',
    tagline: 'Open models, serverless',
    keyPage: 'https://api.together.ai/settings/api-keys',
    preferred: /Llama-3\.3-70B|Qwen.*Coder/i,
  },
  fireworks: {
    monogram: 'Fw',
    tagline: 'Open models, serverless',
    keyPage: 'https://fireworks.ai/account/api-keys',
    preferred: /deepseek-v3|qwen.*coder|llama.*70b/i,
  },
};

/** A model ID the API accepts (for IDs typed by hand). */
export const isModelId = (id: string): boolean =>
  id.length <= MODEL_ID_MAX_LENGTH && MODEL_ID_PATTERN.test(id);

/** The model to preselect: the server's suggestion if the key can use it, else the provider's usual pick. */
export function pickModel(
  provider: UserProvider,
  models: readonly ProviderModel[],
  suggested: string | null,
): string {
  if (suggested && models.some((model) => model.id === suggested)) return suggested;
  const { preferred } = PROVIDER_DISPLAY[provider];
  return models.find((model) => preferred.test(model.id))?.id ?? models[0]?.id ?? '';
}

/** `131072` → `128K tokens`. */
export function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) return `${String(Math.round(tokens / 100_000) / 10)}M tokens`;
  return `${String(Math.round(tokens / 1024))}K tokens`;
}
