import { ProviderError } from '@ai-code-reviewer/review-engine';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { OPENAI_COMPATIBLE, outputTokensFor } from './catalog.js';
import {
  createOpenAiCompatibleProvider,
  parseModelJson,
  schemaInstructions,
} from './openai-compatible.js';
import type { StructuredOutputMode } from './openai-compatible.js';

const KEY = 'test-key-compatible-not-real';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function completion(content: unknown, finishReason = 'stop', model = 'served-model') {
  return jsonResponse({ model, choices: [{ finish_reason: finishReason, message: { content } }] });
}

interface Captured {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

/** Provider whose `fetch` is replaced: nothing leaves the process. */
function providerWith(
  respond: () => Response | Promise<Response>,
  overrides: { structuredOutput?: StructuredOutputMode; extraBody?: Record<string, unknown> } = {},
) {
  const captured: Captured[] = [];
  const provider = createOpenAiCompatibleProvider({
    name: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.example.test/v1',
    apiKey: KEY,
    model: 'gpt-test',
    maxOutputTokens: 8_000,
    structuredOutput: overrides.structuredOutput ?? 'json_schema',
    tokenParameter: 'max_completion_tokens',
    extraBody: overrides.extraBody,
    fetch: async (input, init) => {
      init?.signal?.throwIfAborted();
      captured.push({
        url: input instanceof Request ? input.url : input.toString(),
        headers: new Headers(init?.headers),
        body: (typeof init?.body === 'string' ? JSON.parse(init.body) : {}) as Record<
          string,
          unknown
        >,
      });
      return respond();
    },
  });
  return { provider, captured };
}

const SCHEMA = { type: 'object', properties: {}, required: [], additionalProperties: false };
const REQUEST = { system: 'system prompt', userMessage: 'review this', jsonSchema: SCHEMA };

async function expectProviderError(promise: Promise<unknown>, kind: string, status?: number) {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ProviderError);
  expect(error).toMatchObject({ kind });
  if (status !== undefined) expect((error as ProviderError).details.status).toBe(status);
  // Provider errors never carry the key.
  expect(String(error)).not.toContain(KEY);
  return error as ProviderError;
}

describe('OpenAI-compatible provider', () => {
  it('sends a strict JSON-schema Chat Completions request with the key in a header', async () => {
    const { provider, captured } = providerWith(() => completion('{"ok":true}'));

    const result = await provider.generateStructured(REQUEST);

    expect(result).toEqual({ output: { ok: true }, model: 'served-model' });
    const [call] = captured;
    expect(call?.url).toBe('https://api.example.test/v1/chat/completions');
    expect(call?.url).not.toContain(KEY);
    expect(call?.headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(call?.body).toEqual({
      model: 'gpt-test',
      messages: [
        { role: 'system', content: 'system prompt' },
        { role: 'user', content: 'review this' },
      ],
      max_completion_tokens: 8_000,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'diffguard_output', strict: true, schema: SCHEMA },
      },
      stream: false,
    });
  });

  it('puts the schema in the instructions for JSON mode providers', async () => {
    const { provider, captured } = providerWith(() => completion('{"ok":true}'), {
      structuredOutput: 'json_object',
    });
    await provider.generateStructured(REQUEST);
    const body = captured[0]?.body;
    expect(body?.response_format).toEqual({ type: 'json_object' });
    const [system] = body?.messages as { content: string }[];
    expect(system?.content).toBe(`system prompt\n\n${schemaInstructions(SCHEMA)}`);
    expect(system?.content).toContain(JSON.stringify(SCHEMA));
  });

  it('sends the schema inside JSON mode where the provider constrains it (Together, Fireworks)', async () => {
    const { provider, captured } = providerWith(() => completion('{"ok":true}'), {
      structuredOutput: 'json_object_with_schema',
      extraBody: { provider: { require_parameters: true } },
    });
    await provider.generateStructured(REQUEST);
    expect(captured[0]?.body.response_format).toEqual({ type: 'json_object', schema: SCHEMA });
    expect(captured[0]?.body.provider).toEqual({ require_parameters: true });
  });

  it('reads content given as text parts and falls back to the requested model name', async () => {
    const { provider } = providerWith(() =>
      jsonResponse({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: [
                { type: 'text', text: '{"a":' },
                { type: 'text', text: '1}' },
              ],
            },
          },
        ],
      }),
    );
    expect(await provider.generateStructured(REQUEST)).toEqual({
      output: { a: 1 },
      model: 'gpt-test',
    });
  });

  it.each([
    [401, 'auth'],
    [403, 'auth'],
    [402, 'quota'],
    [429, 'rate_limited'],
    [400, 'bad_request'],
    [404, 'bad_request'],
    [413, 'bad_request'],
    [422, 'bad_request'],
    [500, 'unavailable'],
    [503, 'unavailable'],
    [529, 'unavailable'],
  ])('maps HTTP %i to %s, keeping the status for the retry policy', async (status, kind) => {
    const { provider } = providerWith(() =>
      jsonResponse({ error: { message: `echo ${KEY}` } }, status),
    );
    const error = await expectProviderError(provider.generateStructured(REQUEST), kind, status);
    // The provider's own message (which may echo input) is never passed on.
    expect(error.message).not.toContain('echo');
  });

  it('treats OpenAI’s insufficient_quota 429 as an empty balance, not a rate limit', async () => {
    const { provider } = providerWith(() =>
      jsonResponse({ error: { code: 'insufficient_quota', type: 'insufficient_quota' } }, 429),
    );
    await expectProviderError(provider.generateStructured(REQUEST), 'quota', 429);
  });

  it('maps an error inside a 200 answer (OpenRouter upstream failure)', async () => {
    const { provider } = providerWith(() =>
      jsonResponse({ error: { code: 429, message: 'upstream rate limited' } }),
    );
    await expectProviderError(provider.generateStructured(REQUEST), 'rate_limited', 429);
  });

  it.each([
    ['a refusal', { message: { refusal: 'I cannot help with that.', content: null } }, 'refused'],
    ['a content filter stop', { finish_reason: 'content_filter', message: {} }, 'refused'],
    ['the token limit', { finish_reason: 'length', message: { content: '{"a":' } }, 'truncated'],
  ])('reports %s', async (_name, choice, kind) => {
    const { provider } = providerWith(() => jsonResponse({ choices: [choice] }));
    await expectProviderError(provider.generateStructured(REQUEST), kind);
  });

  it.each([
    ['prose instead of JSON', completion('Here is my review: looks fine')],
    ['no choices', jsonResponse({ choices: [] })],
  ])('reports %s as invalid output (the engine may ask once more)', async (_name, response) => {
    const { provider } = providerWith(() => response);
    await expectProviderError(provider.generateStructured(REQUEST), 'invalid_output');
  });

  it('reports an unreadable (non-JSON) body as an outage', async () => {
    const { provider } = providerWith(() => new Response('<html>Bad gateway</html>'));
    await expectProviderError(provider.generateStructured(REQUEST), 'unavailable');
  });

  it('reports a network failure and a network timeout as unavailable', async () => {
    const { provider } = providerWith(() => {
      throw new TypeError('fetch failed', {
        cause: Object.assign(new Error('timeout'), { code: 'UND_ERR_HEADERS_TIMEOUT' }),
      });
    });
    const error = await expectProviderError(provider.generateStructured(REQUEST), 'unavailable');
    expect(error.details.networkTimeout).toBe(true);
  });

  it('honours the abort signal (the engine’s time budget)', async () => {
    const controller = new AbortController();
    controller.abort();
    const { provider } = providerWith(() => completion('{}'));
    await expectProviderError(
      provider.generateStructured({ ...REQUEST, signal: controller.signal }),
      'aborted',
    );
  });
});

describe('parseModelJson', () => {
  it.each([
    ['{"a":1}', { a: 1 }],
    ['  {"a":1}\n', { a: 1 }],
    ['```json\n{"a":1}\n```', { a: 1 }],
    ['<think>reasoning {not json}</think>\n{"a":1}', { a: 1 }],
  ])('reads %j', (text, expected) => {
    expect(parseModelJson(text)).toEqual(expected);
  });

  it('repairs nothing else', () => {
    expect(() => parseModelJson('Sure! {"a":1}')).toThrow(ProviderError);
  });
});

describe('output token limits', () => {
  const config = loadConfig({ AI_REVIEW_MAX_OUTPUT_TOKENS: '32000' });

  it('caps providers whose models accept fewer output tokens', () => {
    expect(outputTokensFor(config, OPENAI_COMPATIBLE.deepseek, 'deepseek-chat')).toBe(8_192);
    expect(outputTokensFor(config, OPENAI_COMPATIBLE.deepseek, 'deepseek-reasoner')).toBe(32_000);
    expect(outputTokensFor(config, OPENAI_COMPATIBLE.groq, 'llama-4')).toBe(8_192);
    expect(outputTokensFor(config, OPENAI_COMPATIBLE.openai, 'gpt-5')).toBe(32_000);
  });

  it('never raises the server’s own limit', () => {
    const small = loadConfig({ AI_REVIEW_MAX_OUTPUT_TOKENS: '4096' });
    expect(outputTokensFor(small, OPENAI_COMPATIBLE.fireworks, 'any')).toBe(4_096);
  });
});
