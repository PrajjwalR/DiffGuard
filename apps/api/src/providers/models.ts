import Anthropic from '@anthropic-ai/sdk';
import { ProviderError } from '@ai-code-reviewer/review-engine';
import {
  MAX_PROVIDER_MODELS,
  MODEL_ID_MAX_LENGTH,
  MODEL_ID_PATTERN,
} from '@ai-code-reviewer/shared';
import type { ProviderModel } from '@ai-code-reviewer/shared';
import type { AppConfig } from '../config.js';
import { toProviderError } from './anthropic.js';
import { OPENAI_COMPATIBLE, baseUrlFor, isOpenAiCompatible } from './catalog.js';
import type { ListedModel, OpenAiCompatibleProvider } from './catalog.js';
import { errorFromStatus } from './gemini.js';
import { parseBody, sendRequest } from './http.js';
import { chatErrorFromStatus } from './openai-compatible.js';
import type { UserCredentials } from './user-keys.js';

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

interface GeminiModelList {
  models?: {
    name?: string;
    displayName?: string;
    inputTokenLimit?: number;
    supportedGenerationMethods?: string[];
  }[];
}

/** Gemini models that answer `generateContent` but not with reviewable text (speech, images, live audio). */
const GEMINI_NOT_TEXT = /(tts|image|embedding|live|native-audio|audio)/i;

/** Model IDs the API would accept back in the `x-ai-model` header. */
const isUsableId = (id: string) => id.length <= MODEL_ID_MAX_LENGTH && MODEL_ID_PATTERN.test(id);

const positiveInt = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;

/** Builds the public model entry; provider text is trimmed to the contract's limits. */
function toModel(id: string, label: unknown, contextWindow?: unknown): ProviderModel {
  const name = typeof label === 'string' && label.trim() !== '' ? label.trim().slice(0, 200) : id;
  const window = positiveInt(contextWindow);
  return { id, label: name, ...(window ? { contextWindow: window } : {}) };
}

/**
 * Lists the models a key can use, which also proves the key works. Listing
 * models is free with every supported provider, so checking a key costs the
 * user nothing. The key travels in a header, never in the URL.
 */
export async function listModels(
  config: AppConfig,
  credentials: Pick<UserCredentials, 'provider' | 'apiKey'>,
  signal: AbortSignal,
): Promise<ProviderModel[]> {
  const { provider, apiKey } = credentials;
  if (provider === 'gemini') return listGeminiModels(config, apiKey, signal);
  if (provider === 'anthropic') return listAnthropicModels(config, apiKey, signal);
  if (isOpenAiCompatible(provider)) return listCompatibleModels(config, provider, apiKey, signal);
  throw new ProviderError('bad_request', 'Unknown provider');
}

async function listGeminiModels(config: AppConfig, apiKey: string, signal: AbortSignal) {
  const { ok, status, body } = await sendRequest(
    fetch,
    `${config.GEMINI_BASE_URL ?? GEMINI_BASE_URL}/models?pageSize=1000`,
    { headers: { 'x-goog-api-key': apiKey }, signal },
    'Gemini',
  );
  if (!ok) throw errorFromStatus(status, body);
  const data = parseBody<GeminiModelList>(body, 'Gemini');
  return (data.models ?? [])
    .filter((model) => model.supportedGenerationMethods?.includes('generateContent'))
    .flatMap((model) => {
      const id = model.name?.replace(/^models\//, '') ?? '';
      return /^gemini-/i.test(id) && !GEMINI_NOT_TEXT.test(id) && isUsableId(id)
        ? [toModel(id, model.displayName, model.inputTokenLimit)]
        : [];
    })
    .slice(0, MAX_PROVIDER_MODELS);
}

async function listAnthropicModels(config: AppConfig, apiKey: string, signal: AbortSignal) {
  const client = new Anthropic({
    apiKey,
    maxRetries: 0,
    timeout: 20_000,
    ...(config.ANTHROPIC_BASE_URL ? { baseURL: config.ANTHROPIC_BASE_URL } : {}),
  });
  try {
    const page = await client.models.list({ limit: 100 }, { signal });
    return page.data
      .filter((model) => isUsableId(model.id))
      .map((model) => toModel(model.id, model.display_name));
  } catch (error) {
    throw toProviderError(error);
  }
}

/**
 * Reads an OpenAI-style model list: `{ data: [...] }`, or a bare array (Together AI).
 * Entries without a usable ID are skipped.
 */
export function readModelList(data: unknown): ListedModel[] {
  const entries: unknown[] = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as { data?: unknown }).data)
      ? (data as { data: unknown[] }).data
      : [];
  return entries.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const raw = entry as Record<string, unknown>;
    return typeof raw.id === 'string' && isUsableId(raw.id) ? [{ id: raw.id, raw }] : [];
  });
}

async function listCompatibleModels(
  config: AppConfig,
  provider: OpenAiCompatibleProvider,
  apiKey: string,
  signal: AbortSignal,
): Promise<ProviderModel[]> {
  const spec = OPENAI_COMPATIBLE[provider];
  const baseUrl = baseUrlFor(config, spec);
  const get = async (path: string) => {
    const { ok, status, body } = await sendRequest(
      fetch,
      `${baseUrl}${path}`,
      { headers: { authorization: `Bearer ${apiKey}` }, signal },
      spec.label,
    );
    if (!ok) throw chatErrorFromStatus(status, body, spec.label);
    return parseBody<unknown>(body, spec.label);
  };

  // A public model list proves nothing about the key: check the key first.
  if (spec.keyCheckPath) await get(spec.keyCheckPath);
  const listed = readModelList(await get('/models')).filter(spec.supports);

  const seen = new Set<string>();
  const unique = listed.filter(({ id }) => !seen.has(id) && Boolean(seen.add(id)));
  // Newest first when the provider dates its models; otherwise alphabetical.
  const created = (model: ListedModel) => positiveInt(model.raw.created) ?? 0;
  unique.sort((a, b) => created(b) - created(a) || a.id.localeCompare(b.id));
  return unique
    .slice(0, MAX_PROVIDER_MODELS)
    .map(({ id, raw }) =>
      toModel(
        id,
        raw.name ?? raw.display_name,
        raw.context_length ?? raw.context_window ?? raw.max_context_length,
      ),
    );
}
