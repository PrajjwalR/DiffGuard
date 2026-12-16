import Anthropic from '@anthropic-ai/sdk';
import {
  AI_KEY_HEADERS,
  MODEL_ID_MAX_LENGTH,
  MODEL_ID_PATTERN,
  USER_PROVIDERS,
} from '@ai-code-reviewer/shared';
import type { UserProvider } from '@ai-code-reviewer/shared';
import type { AiProvider } from '@ai-code-reviewer/review-engine';
import type { FastifyRequest } from 'fastify';
import { DEFAULT_REVIEW_MODELS } from '../config.js';
import type { AppConfig } from '../config.js';
import { ApiError } from '../errors.js';
import { createAnthropicProvider } from './anthropic.js';
import { OPENAI_COMPATIBLE, baseUrlFor, isOpenAiCompatible, outputTokensFor } from './catalog.js';
import { createGeminiProvider } from './gemini.js';
import { createOpenAiCompatibleProvider } from './openai-compatible.js';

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
const isModelId = (model: string) =>
  model.length <= MODEL_ID_MAX_LENGTH && MODEL_ID_PATTERN.test(model);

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

/** Validates the provider and key headers. Error messages never contain the key. */
export function readUserKey(request: FastifyRequest): Pick<UserCredentials, 'provider' | 'apiKey'> {
  const provider = headerOf(request, PROVIDER_HEADER);
  const apiKey = headerOf(request, KEY_HEADER);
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
      'Choose a supported AI provider in AI provider settings.',
      { retryable: false },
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
  return { provider, apiKey };
}

/** Validates the provider, key, and model headers for an AI request. */
export function readUserCredentials(request: FastifyRequest): UserCredentials {
  const { provider, apiKey } = readUserKey(request);
  const model = headerOf(request, MODEL_HEADER);
  if (model !== undefined && model !== '' && !isModelId(model)) {
    throw new ApiError(
      400,
      'INVALID_MODEL',
      'Choose a model from the list in AI provider settings.',
      { retryable: false },
    );
  }
  // Only Gemini and Anthropic have a server default; other providers' catalogs change too
  // often to guess a model (ADR-063).
  const fallback =
    provider === 'gemini' || provider === 'anthropic' ? DEFAULT_REVIEW_MODELS[provider] : '';
  if (!fallback && !model) {
    throw new ApiError(400, 'INVALID_MODEL', 'Choose a model in AI provider settings.', {
      retryable: false,
    });
  }
  return { provider, apiKey, model: model || fallback };
}

/** A provider bound to one user's key, for one request. */
export function buildUserProvider(config: AppConfig, credentials: UserCredentials): AiProvider {
  const { provider } = credentials;
  if (isOpenAiCompatible(provider)) {
    const spec = OPENAI_COMPATIBLE[provider];
    return createOpenAiCompatibleProvider({
      name: provider,
      label: spec.label,
      baseUrl: baseUrlFor(config, spec),
      apiKey: credentials.apiKey,
      model: credentials.model,
      maxOutputTokens: outputTokensFor(config, spec, credentials.model),
      structuredOutput: spec.structuredOutput,
      tokenParameter: spec.tokenParameter,
      extraBody: spec.extraBody,
    });
  }
  if (provider === 'gemini') {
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
