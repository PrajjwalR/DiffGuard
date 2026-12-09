import Anthropic from '@anthropic-ai/sdk';
import { AI_KEY_HEADERS, USER_PROVIDERS } from '@ai-code-reviewer/shared';
import type { UserProvider } from '@ai-code-reviewer/shared';
import type { AiProvider } from '@ai-code-reviewer/review-engine';
import type { FastifyRequest } from 'fastify';
import { DEFAULT_REVIEW_MODELS } from '../config.js';
import type { AppConfig } from '../config.js';
import { ApiError } from '../errors.js';
import { createAnthropicProvider } from './anthropic.js';
import { createGeminiProvider } from './gemini.js';

/**
 * Bring Your Own Key (ADR-057). Each AI request carries the user's provider,
 * key, and model in headers (never the URL or body, so it cannot end up in
 * access logs or saved request bodies). A provider is built for that request
 * only; the key is never logged, stored, or returned.
 */
const KEY_HEADER = AI_KEY_HEADERS.apiKey;
const PROVIDER_HEADER = AI_KEY_HEADERS.provider;
const MODEL_HEADER = AI_KEY_HEADERS.model;

/** Printable ASCII, no spaces: every supported provider's key format fits. */
const KEY_PATTERN = /^[\x21-\x7e]{10,400}$/;
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

export interface UserCredentials {
  provider: UserProvider;
  apiKey: string;
  model: string;
}

/** Resolves the provider for one request; `null` means "not configured". */
export type ProviderResolver = (request: FastifyRequest) => AiProvider | null;

const headerOf = (request: FastifyRequest, name: string): string | undefined => {
  const value = request.headers[name];
  return typeof value === 'string' ? value.trim() : undefined;
};

export function isUserProvider(value: unknown): value is UserProvider {
  return typeof value === 'string' && (USER_PROVIDERS as readonly string[]).includes(value);
}

/** Validates the key headers. Error messages never contain the key. */
export function readUserCredentials(
  request: FastifyRequest,
  options: { requireModel: boolean } = { requireModel: false },
): UserCredentials {
  const provider = headerOf(request, PROVIDER_HEADER);
  const apiKey = headerOf(request, KEY_HEADER);
  const model = headerOf(request, MODEL_HEADER);
  if (!apiKey) {
    throw new ApiError(
      401,
      'API_KEY_REQUIRED',
      'Add your AI provider API key in AI provider settings to use AI review.',
      { retryable: false },
    );
  }
  if (!isUserProvider(provider)) {
    throw new ApiError(
      400,
      'INVALID_PROVIDER',
      'Choose a supported AI provider (Gemini or Anthropic).',
      {
        retryable: false,
      },
    );
  }
  if (!KEY_PATTERN.test(apiKey)) {
    throw new ApiError(
      400,
      'INVALID_API_KEY_FORMAT',
      'That does not look like an API key. Paste the whole key, without spaces.',
      { retryable: false },
    );
  }
  if (model !== undefined && model !== '' && !MODEL_PATTERN.test(model)) {
    throw new ApiError(
      400,
      'INVALID_MODEL',
      'Choose a model from the list in AI provider settings.',
      {
        retryable: false,
      },
    );
  }
  if (options.requireModel && !model) {
    throw new ApiError(400, 'INVALID_MODEL', 'Choose a model in AI provider settings.', {
      retryable: false,
    });
  }
  return { provider, apiKey, model: model || DEFAULT_REVIEW_MODELS[provider] };
}

/** A provider bound to one user's key, for one request. */
export function buildUserProvider(config: AppConfig, credentials: UserCredentials): AiProvider {
  if (credentials.provider === 'gemini') {
    return createGeminiProvider({
      apiKey: credentials.apiKey,
      model: credentials.model,
      maxOutputTokens: config.AI_REVIEW_MAX_OUTPUT_TOKENS,
      ...(config.GEMINI_BASE_URL ? { baseUrl: config.GEMINI_BASE_URL } : {}),
    });
  }
  return createAnthropicProvider({
    client: new Anthropic({
      apiKey: credentials.apiKey,
      maxRetries: 0, // the engine's retry policy decides (ADR-019)
      timeout: config.AI_REVIEW_TIMEOUT_MS,
      ...(config.ANTHROPIC_BASE_URL ? { baseURL: config.ANTHROPIC_BASE_URL } : {}),
    }),
    model: credentials.model,
    effort: config.AI_REVIEW_EFFORT,
    maxOutputTokens: config.AI_REVIEW_MAX_OUTPUT_TOKENS,
    refusalFallback: config.AI_REVIEW_REFUSAL_FALLBACK,
  });
}

/** Builds each request's provider from the user's headers. */
export function createUserKeyResolver(config: AppConfig): ProviderResolver {
  return (request) => buildUserProvider(config, readUserCredentials(request));
}
