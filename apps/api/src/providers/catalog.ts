import type { UserProvider } from '@ai-code-reviewer/shared';
import type { AppConfig } from '../config.js';
import type { StructuredOutputMode } from './openai-compatible.js';

/**
 * The providers that speak the OpenAI Chat Completions protocol (ADR-063), and
 * how each one differs. Every entry was checked against the provider's own API
 * documentation for: the base URL, Bearer authentication, the model list
 * endpoint and its shape, and which structured-output mode it accepts. Nothing
 * here was verified against live accounts (no paid calls in development).
 */
export type OpenAiCompatibleProvider = Exclude<UserProvider, 'anthropic' | 'gemini'>;

/** One entry of a provider's model list, as far as discovery needs it. */
export interface ListedModel {
  id: string;
  /** The provider's own record, for provider-specific filters. Untrusted. */
  raw: Record<string, unknown>;
}

export interface OpenAiCompatibleSpec {
  label: string;
  baseUrl: string;
  /** Environment variable that overrides `baseUrl` (tests, proxies). */
  baseUrlEnv: keyof AppConfig;
  structuredOutput: StructuredOutputMode;
  tokenParameter: 'max_tokens' | 'max_completion_tokens';
  /** Largest output a model accepts, when lower than the server's setting. */
  outputTokenCap?: (model: string) => number;
  extraBody?: Readonly<Record<string, unknown>>;
  /**
   * Endpoint that proves the key works when the model list is public
   * (OpenRouter); otherwise listing models with the key proves it.
   */
  keyCheckPath?: string;
  /** Keeps models that can answer a chat request with JSON. */
  supports: (model: ListedModel) => boolean;
}

const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** Matches model families that are not text chat models (embeddings, speech, images…). */
const NOT_CHAT =
  /(embed|whisper|tts|transcribe|speech|audio|realtime|moderation|rerank|image|imagine|dall-e|flux|stable-diffusion|sdxl|video|ocr|guard)/i;

export const OPENAI_COMPATIBLE: Readonly<Record<OpenAiCompatibleProvider, OpenAiCompatibleSpec>> = {
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    baseUrlEnv: 'OPENAI_BASE_URL',
    structuredOutput: 'json_schema',
    tokenParameter: 'max_completion_tokens',
    // Structured outputs on Chat Completions: GPT-4o (from 2024-08-06), GPT-4.1, GPT-5 and
    // later, and the o-series from o1. Codex, -pro, search, and deep-research models are
    // Responses-API only; o1-mini/o1-preview and the first GPT-4o snapshot lack the feature.
    supports: ({ id }) =>
      /^(gpt-4o|gpt-4\.\d|gpt-[5-9]|o[1-9])/.test(id) &&
      !NOT_CHAT.test(id) &&
      !/(codex|search|deep-research|computer-use|instruct|-pro(-|$)|^o1-mini|^o1-preview|^gpt-4o-2024-05-13$)/.test(
        id,
      ),
  },
  openrouter: {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    baseUrlEnv: 'OPENROUTER_BASE_URL',
    structuredOutput: 'json_schema',
    tokenParameter: 'max_tokens',
    // Route only to upstream providers that honour every parameter we send (the JSON schema).
    extraBody: { provider: { require_parameters: true } },
    keyCheckPath: '/key',
    supports: ({ raw }) => {
      const parameters = Array.isArray(raw.supported_parameters) ? raw.supported_parameters : [];
      const architecture = raw.architecture as { output_modalities?: unknown } | undefined;
      const outputs = Array.isArray(architecture?.output_modalities)
        ? architecture.output_modalities
        : ['text'];
      return parameters.includes('structured_outputs') && outputs.includes('text');
    },
  },
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    baseUrlEnv: 'DEEPSEEK_BASE_URL',
    // JSON Output mode only (no JSON-schema response format).
    structuredOutput: 'json_object',
    tokenParameter: 'max_tokens',
    // deepseek-chat accepts at most 8K output tokens; the reasoner accepts more.
    outputTokenCap: (model) => (/reasoner/.test(model) ? 32_000 : 8_192),
    supports: ({ id }) => !NOT_CHAT.test(id),
  },
  xai: {
    label: 'xAI',
    baseUrl: 'https://api.x.ai/v1',
    baseUrlEnv: 'XAI_BASE_URL',
    structuredOutput: 'json_schema',
    tokenParameter: 'max_tokens',
    supports: ({ id }) => !NOT_CHAT.test(id),
  },
  mistral: {
    label: 'Mistral AI',
    baseUrl: 'https://api.mistral.ai/v1',
    baseUrlEnv: 'MISTRAL_BASE_URL',
    structuredOutput: 'json_schema',
    tokenParameter: 'max_tokens',
    supports: ({ id, raw }) => {
      const capabilities = raw.capabilities as { completion_chat?: unknown } | undefined;
      const retired = str(raw.deprecation);
      return (
        capabilities?.completion_chat !== false &&
        !NOT_CHAT.test(id) &&
        !(retired && Date.parse(retired) < Date.now())
      );
    },
  },
  groq: {
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    baseUrlEnv: 'GROQ_BASE_URL',
    // Strict JSON schemas are limited to a few Groq models; JSON mode works on all chat models.
    structuredOutput: 'json_object',
    tokenParameter: 'max_tokens',
    outputTokenCap: () => 8_192,
    supports: ({ id, raw }) =>
      raw.active !== false && !NOT_CHAT.test(id) && !/(playai|orpheus|compound)/i.test(id),
  },
  together: {
    label: 'Together AI',
    baseUrl: 'https://api.together.xyz/v1',
    baseUrlEnv: 'TOGETHER_BASE_URL',
    structuredOutput: 'json_object_with_schema',
    tokenParameter: 'max_tokens',
    outputTokenCap: () => 8_192,
    supports: ({ id, raw }) => raw.type === 'chat' && !NOT_CHAT.test(id),
  },
  fireworks: {
    label: 'Fireworks AI',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    baseUrlEnv: 'FIREWORKS_BASE_URL',
    structuredOutput: 'json_object_with_schema',
    tokenParameter: 'max_tokens',
    outputTokenCap: () => 16_384,
    supports: ({ id, raw }) => raw.supports_chat !== false && !NOT_CHAT.test(id),
  },
};

export function isOpenAiCompatible(provider: UserProvider): provider is OpenAiCompatibleProvider {
  return provider in OPENAI_COMPATIBLE;
}

/** The provider's API root, honouring a configured override. */
export function baseUrlFor(config: AppConfig, spec: OpenAiCompatibleSpec): string {
  const override = config[spec.baseUrlEnv];
  return (typeof override === 'string' ? override : spec.baseUrl).replace(/\/+$/, '');
}

/** The output-token limit for one request: the server's setting, capped per model. */
export function outputTokensFor(
  config: AppConfig,
  spec: OpenAiCompatibleSpec,
  model: string,
): number {
  const cap = spec.outputTokenCap?.(model);
  return cap === undefined
    ? config.AI_REVIEW_MAX_OUTPUT_TOKENS
    : Math.min(cap, config.AI_REVIEW_MAX_OUTPUT_TOKENS);
}
