import Anthropic from '@anthropic-ai/sdk';
import { ProviderError } from '@ai-code-reviewer/review-engine';
import type { ProviderModel } from '@ai-code-reviewer/shared';
import type { AppConfig } from '../config.js';
import { toProviderError } from './anthropic.js';
import { errorFromStatus } from './gemini.js';
import type { UserCredentials } from './user-keys.js';

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const MAX_MODELS = 100;

interface GeminiModelList {
  models?: { name?: string; displayName?: string; supportedGenerationMethods?: string[] }[];
}

/**
 * Lists the models a key can use, which also proves the key works. Listing
 * models is free with both providers, so checking a key costs the user
 * nothing. The key travels in a header, never in the URL.
 */
export async function listModels(
  config: AppConfig,
  credentials: Pick<UserCredentials, 'provider' | 'apiKey'>,
  signal: AbortSignal,
): Promise<ProviderModel[]> {
  if (credentials.provider === 'gemini') {
    let response: Response;
    try {
      response = await fetch(`${config.GEMINI_BASE_URL ?? GEMINI_BASE_URL}/models?pageSize=1000`, {
        headers: { 'x-goog-api-key': credentials.apiKey },
        signal,
      });
    } catch (error) {
      throw new ProviderError('unavailable', 'Could not connect to the Gemini API', {
        cause: error,
      });
    }
    const body = await response.text();
    if (!response.ok) throw errorFromStatus(response.status, body);
    let data: GeminiModelList;
    try {
      data = JSON.parse(body) as GeminiModelList;
    } catch (error) {
      throw new ProviderError('unavailable', 'Gemini API returned an unreadable response', {
        cause: error,
      });
    }
    return (data.models ?? [])
      .filter((model) => model.supportedGenerationMethods?.includes('generateContent'))
      .flatMap((model) => {
        const id = model.name?.replace(/^models\//, '') ?? '';
        return /^gemini-/i.test(id) ? [{ id, label: model.displayName || id }] : [];
      })
      .slice(0, MAX_MODELS);
  }

  const client = new Anthropic({
    apiKey: credentials.apiKey,
    maxRetries: 0,
    timeout: 20_000,
    ...(config.ANTHROPIC_BASE_URL ? { baseURL: config.ANTHROPIC_BASE_URL } : {}),
  });
  try {
    const page = await client.models.list({ limit: MAX_MODELS }, { signal });
    return page.data.map((model) => ({ id: model.id, label: model.display_name || model.id }));
  } catch (error) {
    throw toProviderError(error);
  }
}
