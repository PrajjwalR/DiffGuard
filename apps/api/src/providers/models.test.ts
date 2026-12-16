import { ProviderError } from '@ai-code-reviewer/review-engine';
import { providerCheckResponseSchema } from '@ai-code-reviewer/shared';
import type { UserProvider } from '@ai-code-reviewer/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.js';
import { listModels, readModelList } from './models.js';

/**
 * Model discovery per provider, against canned model lists shaped like each
 * provider's documented response. `fetch` is stubbed: nothing leaves the process.
 */
const KEY = 'test-key-models-not-real';
const config = loadConfig({});

interface Call {
  url: string;
  headers: Headers;
}

function stubFetch(byPath: Record<string, { status?: number; body: unknown }>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    calls.push({ url, headers: new Headers(init?.headers) });
    const path = Object.keys(byPath).find((suffix) => url.endsWith(suffix));
    const answer = path ? byPath[path] : { status: 404, body: {} };
    return Promise.resolve(
      new Response(JSON.stringify(answer?.body), { status: answer?.status ?? 200 }),
    );
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const list = (provider: UserProvider) =>
  listModels(config, { provider, apiKey: KEY }, new AbortController().signal);

const ids = async (provider: UserProvider) => (await list(provider)).map((model) => model.id);

describe('model discovery', () => {
  it('OpenAI: keeps chat models with structured outputs, newest first', async () => {
    const calls = stubFetch({
      '/v1/models': {
        body: {
          object: 'list',
          data: [
            { id: 'gpt-4o-mini', created: 1_721_000_000 },
            { id: 'gpt-5.2', created: 1_765_000_000 },
            { id: 'o3', created: 1_744_000_000 },
            { id: 'text-embedding-3-large', created: 1_705_000_000 },
            { id: 'gpt-4o-realtime-preview', created: 1_727_000_000 },
            { id: 'gpt-4o-mini-tts', created: 1_742_000_000 },
            { id: 'dall-e-3', created: 1_698_000_000 },
            { id: 'whisper-1', created: 1_677_000_000 },
            { id: 'gpt-3.5-turbo', created: 1_677_000_000 },
            { id: 'gpt-5-codex', created: 1_758_000_000 },
            { id: 'gpt-5-pro', created: 1_759_000_000 },
            { id: 'o1-mini', created: 1_725_000_000 },
            { id: 'gpt-4o-2024-05-13', created: 1_715_000_000 },
            { id: 'omni-moderation-latest', created: 1_731_000_000 },
          ],
        },
      },
    });
    expect(await ids('openai')).toEqual(['gpt-5.2', 'o3', 'gpt-4o-mini']);
    expect(calls[0]?.url).toBe('https://api.openai.com/v1/models');
    expect(calls[0]?.headers.get('authorization')).toBe(`Bearer ${KEY}`);
  });

  it('OpenRouter: proves the key first (the list is public), keeps structured-output text models', async () => {
    const calls = stubFetch({
      '/api/v1/key': { body: { data: { label: 'sk-or-…', usage: 0 } } },
      '/api/v1/models': {
        body: {
          data: [
            {
              id: 'anthropic/claude-sonnet-5.5',
              name: 'Anthropic: Claude Sonnet 5.5',
              context_length: 1_000_000,
              supported_parameters: ['max_tokens', 'structured_outputs', 'response_format'],
              architecture: { output_modalities: ['text'] },
            },
            {
              id: 'meta-llama/llama-4-scout:free',
              name: 'Llama 4 Scout (free)',
              supported_parameters: ['max_tokens'],
            },
            {
              id: 'google/gemini-image',
              name: 'Image model',
              supported_parameters: ['structured_outputs'],
              architecture: { output_modalities: ['image'] },
            },
          ],
        },
      },
    });
    expect(await list('openrouter')).toEqual([
      {
        id: 'anthropic/claude-sonnet-5.5',
        label: 'Anthropic: Claude Sonnet 5.5',
        contextWindow: 1_000_000,
      },
    ]);
    expect(calls.map((call) => call.url)).toEqual([
      'https://openrouter.ai/api/v1/key',
      'https://openrouter.ai/api/v1/models',
    ]);
  });

  it('OpenRouter: a rejected key stops before listing', async () => {
    const calls = stubFetch({ '/api/v1/key': { status: 401, body: { error: {} } } });
    const error: unknown = await list('openrouter').catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: 'auth' });
    expect(calls).toHaveLength(1);
  });

  it('DeepSeek: lists its chat models', async () => {
    const calls = stubFetch({
      '/models': {
        body: {
          object: 'list',
          data: [
            { id: 'deepseek-chat', object: 'model', owned_by: 'deepseek' },
            { id: 'deepseek-reasoner', object: 'model', owned_by: 'deepseek' },
          ],
        },
      },
    });
    expect(await ids('deepseek')).toEqual(['deepseek-chat', 'deepseek-reasoner']);
    expect(calls[0]?.url).toBe('https://api.deepseek.com/models');
  });

  it('xAI: drops image and video models', async () => {
    stubFetch({
      '/v1/models': {
        body: {
          data: [
            { id: 'grok-4', created: 1_752_000_000 },
            { id: 'grok-imagine-image', created: 1_760_000_000 },
            { id: 'grok-2-image-1212', created: 1_733_000_000 },
          ],
        },
      },
    });
    expect(await ids('xai')).toEqual(['grok-4']);
  });

  it('Mistral: keeps chat-capable, non-retired models once each', async () => {
    stubFetch({
      '/v1/models': {
        body: {
          data: [
            {
              id: 'mistral-large-latest',
              name: 'mistral-large-2511',
              max_context_length: 262_144,
              capabilities: { completion_chat: true },
            },
            { id: 'mistral-large-latest', capabilities: { completion_chat: true } },
            { id: 'mistral-embed', capabilities: { completion_chat: false } },
            { id: 'mistral-ocr-latest', capabilities: { completion_chat: false } },
            {
              id: 'open-mistral-7b',
              capabilities: { completion_chat: true },
              deprecation: '2025-03-30T00:00:00Z',
            },
          ],
        },
      },
    });
    expect(await list('mistral')).toEqual([
      { id: 'mistral-large-latest', label: 'mistral-large-2511', contextWindow: 262_144 },
    ]);
  });

  it('Groq: keeps active chat models only', async () => {
    const calls = stubFetch({
      '/openai/v1/models': {
        body: {
          data: [
            { id: 'llama-3.3-70b-versatile', active: true, context_window: 131_072 },
            { id: 'openai/gpt-oss-120b', active: true, context_window: 131_072 },
            { id: 'whisper-large-v3', active: true },
            { id: 'meta-llama/llama-guard-4-12b', active: true },
            { id: 'playai-tts', active: true },
            { id: 'old-model', active: false },
          ],
        },
      },
    });
    expect(await ids('groq')).toEqual(['llama-3.3-70b-versatile', 'openai/gpt-oss-120b']);
    expect(calls[0]?.url).toBe('https://api.groq.com/openai/v1/models');
  });

  it('Together AI: reads its bare-array list and keeps chat models', async () => {
    stubFetch({
      '/v1/models': {
        body: [
          {
            id: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
            display_name: 'Llama 3.3 70B',
            type: 'chat',
            context_length: 131_072,
          },
          { id: 'BAAI/bge-large-en-v1.5', type: 'embedding' },
          { id: 'black-forest-labs/FLUX.1-schnell', type: 'image' },
        ],
      },
    });
    expect(await list('together')).toEqual([
      {
        id: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
        label: 'Llama 3.3 70B',
        contextWindow: 131_072,
      },
    ]);
  });

  it('Fireworks AI: keeps chat models, including account-scoped IDs', async () => {
    const calls = stubFetch({
      '/inference/v1/models': {
        body: {
          data: [
            { id: 'accounts/fireworks/models/deepseek-v3p1', supports_chat: true },
            { id: 'accounts/fireworks/models/flux-1-dev-fp8', supports_chat: false },
            { id: 'accounts/fireworks/models/nomic-embed-text-v1p5' },
          ],
        },
      },
    });
    expect(await ids('fireworks')).toEqual(['accounts/fireworks/models/deepseek-v3p1']);
    expect(calls[0]?.url).toBe('https://api.fireworks.ai/inference/v1/models');
  });

  it('skips IDs the API would refuse back, and the answer matches the public contract', async () => {
    stubFetch({
      '/v1/models': {
        body: {
          data: [
            { id: 'gpt-5', created: 2 },
            { id: '../gpt-5', created: 1 },
            { id: 'gpt-5 mini', created: 1 },
            { id: 42 },
            null,
          ],
        },
      },
    });
    const models = await list('openai');
    expect(models.map((model) => model.id)).toEqual(['gpt-5']);
    expect(providerCheckResponseSchema.parse({ provider: 'openai', models })).toBeTruthy();
  });

  it.each([
    [401, 'auth'],
    [402, 'quota'],
    [429, 'rate_limited'],
    [503, 'unavailable'],
  ])('maps a %i from the model list to %s', async (status, kind) => {
    stubFetch({ '/models': { status, body: { error: { message: 'nope' } } } });
    const error: unknown = await list('mistral').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind });
  });

  it('reports a malformed list body as an outage, and an odd shape as no models', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('not json')));
    await expect(list('groq')).rejects.toMatchObject({ kind: 'unavailable' });
    expect(readModelList({ models: 'nope' })).toEqual([]);
  });

  it('Gemini: keeps text models only (no speech, image, or live audio) with their context window', async () => {
    stubFetch({
      '/models?pageSize=1000': {
        body: {
          models: [
            {
              name: 'models/gemini-3.5-pro',
              displayName: 'Gemini 3.5 Pro',
              inputTokenLimit: 1_048_576,
              supportedGenerationMethods: ['generateContent'],
            },
            ...[
              'gemini-2.5-flash-preview-tts',
              'gemini-2.5-flash-image',
              'gemini-live-2.5-flash',
              'gemini-2.5-flash-native-audio-preview',
              'gemini-embedding-001',
            ].map((id) => ({
              name: `models/${id}`,
              supportedGenerationMethods: ['generateContent'],
            })),
          ],
        },
      },
    });
    expect(await list('gemini')).toEqual([
      { id: 'gemini-3.5-pro', label: 'Gemini 3.5 Pro', contextWindow: 1_048_576 },
    ]);
  });

  it('honours a configured base URL (tests, proxies)', async () => {
    const calls = stubFetch({ '/models': { body: { data: [{ id: 'grok-4' }] } } });
    await listModels(
      loadConfig({ XAI_BASE_URL: 'http://127.0.0.1:9/xai/' }),
      { provider: 'xai', apiKey: KEY },
      new AbortController().signal,
    );
    expect(calls[0]?.url).toBe('http://127.0.0.1:9/xai/models');
  });
});
