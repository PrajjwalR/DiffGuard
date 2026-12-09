import Anthropic from '@anthropic-ai/sdk';
import type { AiProvider } from '@ai-code-reviewer/review-engine';
import { DEFAULT_REVIEW_MODELS } from '../config.js';
import type { AppConfig } from '../config.js';
import { createAnthropicProvider } from './anthropic.js';
import { createGeminiProvider } from './gemini.js';

/**
 * Builds the configured review provider, or `null` when credentials are
 * missing (the API still runs; reviews report that they are not configured).
 */
export function createReviewProvider(config: AppConfig): AiProvider | null {
  const model = config.AI_REVIEW_MODEL ?? DEFAULT_REVIEW_MODELS[config.AI_PROVIDER];
  switch (config.AI_PROVIDER) {
    case 'anthropic': {
      if (!config.ANTHROPIC_API_KEY) return null;
      const client = new Anthropic({
        apiKey: config.ANTHROPIC_API_KEY,
        // No SDK retries: the engine's retry policy (ADR-019) decides for every
        // provider. The overall time budget is enforced via AbortSignal.
        maxRetries: 0,
        timeout: config.AI_REVIEW_TIMEOUT_MS,
      });
      return createAnthropicProvider({
        client,
        model,
        effort: config.AI_REVIEW_EFFORT,
        maxOutputTokens: config.AI_REVIEW_MAX_OUTPUT_TOKENS,
        refusalFallback: config.AI_REVIEW_REFUSAL_FALLBACK,
      });
    }
    case 'gemini': {
      if (!config.GEMINI_API_KEY) return null;
      return createGeminiProvider({
        apiKey: config.GEMINI_API_KEY,
        model,
        maxOutputTokens: config.AI_REVIEW_MAX_OUTPUT_TOKENS,
      });
    }
  }
}

/** Provider and model as configured, whether or not a key is present. */
export function describeAiConfig(config: AppConfig, provider: AiProvider | null) {
  return {
    provider: config.AI_PROVIDER,
    model: provider?.model ?? config.AI_REVIEW_MODEL ?? DEFAULT_REVIEW_MODELS[config.AI_PROVIDER],
    configured: provider !== null,
    keySource: config.AI_KEY_SOURCE,
  };
}
