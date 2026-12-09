import { ProviderError } from '@ai-code-reviewer/review-engine';
import { describe, expect, it } from 'vitest';
import { createGeminiProvider } from './gemini.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function candidate(text: string, finishReason = 'STOP', modelVersion = 'gemini-4-hydrogen') {
  return jsonResponse({
    candidates: [{ finishReason, content: { role: 'model', parts: [{ text }] } }],
    modelVersion,
  });
}

interface Captured {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

/** Provider whose `fetch` is replaced: nothing leaves the process. */
function providerWith(respond: (attempt: number) => Response | Promise<Response>) {
  const captured: Captured[] = [];
  const provider = createGeminiProvider({
    apiKey: 'test-key',
    model: 'gemini-4-hydrogen',
    maxOutputTokens: 32_000,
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
      return respond(captured.length);
    },
  });
  return { provider, captured };
}

const REQUEST = {
  system: 'system prompt',
  userMessage: 'review this',
  jsonSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
};

async function expectProviderError(promise: Promise<unknown>, kind: string) {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ProviderError);
  expect(error).toMatchObject({ kind });
}

describe('Gemini provider', () => {
  it('sends a structured-output request and returns the parsed JSON', async () => {
    const { provider, captured } = providerWith(() => candidate('{"ok":true}'));

    const result = await provider.generateStructured(REQUEST);

    expect(result).toEqual({ output: { ok: true }, model: 'gemini-4-hydrogen' });
    const [call] = captured;
    expect(call?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent',
    );
    expect(call?.url).not.toContain('test-key');
    expect(call?.headers.get('x-goog-api-key')).toBe('test-key');
    expect(call?.body).toEqual({
      systemInstruction: { parts: [{ text: 'system prompt' }] },
      contents: [{ role: 'user', parts: [{ text: 'review this' }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: REQUEST.jsonSchema,
        maxOutputTokens: 32_000,
      },
    });
  });

  it('ignores thought parts and joins the answer text', async () => {
    const { provider } = providerWith(() =>
      jsonResponse({
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [{ text: 'thinking…', thought: true }, { text: '{"a":' }, { text: '1}' }],
            },
          },
        ],
      }),
    );
    await expect(provider.generateStructured(REQUEST)).resolves.toEqual({
      output: { a: 1 },
      model: 'gemini-4-hydrogen',
    });
  });

  it.each([
    ['SAFETY', 'refused'],
    ['PROHIBITED_CONTENT', 'refused'],
    ['MAX_TOKENS', 'truncated'],
  ])('maps finishReason %s to %s', async (finishReason, kind) => {
    const { provider } = providerWith(() => candidate('{"partial":', finishReason));
    await expectProviderError(provider.generateStructured(REQUEST), kind);
  });

  it('maps a blocked prompt to refused', async () => {
    const { provider } = providerWith(() =>
      jsonResponse({ promptFeedback: { blockReason: 'SAFETY' } }),
    );
    await expectProviderError(provider.generateStructured(REQUEST), 'refused');
  });

  it('reports non-JSON text as invalid_output', async () => {
    const { provider } = providerWith(() => candidate('not json'));
    await expectProviderError(provider.generateStructured(REQUEST), 'invalid_output');
  });

  it.each([
    [400, 'API key not valid. Please pass a valid API key.', 'auth'],
    [403, 'permission denied', 'auth'],
    [429, 'quota exceeded', 'rate_limited'],
    [400, 'Invalid JSON payload', 'bad_request'],
    [404, 'model not found', 'bad_request'],
    [500, 'internal', 'unavailable'],
    [503, 'overloaded', 'unavailable'],
  ])('maps HTTP %i (%s) to %s', async (status, message, kind) => {
    const { provider } = providerWith(() =>
      jsonResponse({ error: { code: status, message } }, status),
    );
    await expectProviderError(provider.generateStructured(REQUEST), kind);
  });

  it('never includes the API key in error messages', async () => {
    const { provider } = providerWith(() => jsonResponse({ error: { message: 'x' } }, 500));
    const error = (await provider.generateStructured(REQUEST).catch((e: unknown) => e)) as Error;
    expect(error.message).not.toContain('test-key');
  });

  // Retries are the engine's decision (ADR-019): the adapter calls once and reports details.
  it.each([429, 500, 502, 503, 504, 400, 401])(
    'makes exactly one call on HTTP %i and reports the status',
    async (status) => {
      const { provider, captured } = providerWith(() =>
        jsonResponse({ error: { code: status, message: 'x' } }, status),
      );
      const error = await provider.generateStructured(REQUEST).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ProviderError);
      expect((error as ProviderError).details).toEqual({ status });
      expect(captured).toHaveLength(1);
    },
  );

  it('maps network failures to unavailable, marking timeouts', async () => {
    const plain = providerWith(() => Promise.reject(new TypeError('fetch failed')));
    const refused = await plain.provider.generateStructured(REQUEST).catch((e: unknown) => e);
    expect(refused).toMatchObject({ kind: 'unavailable', details: { networkTimeout: false } });

    const timeout = Object.assign(new Error('Connect Timeout Error'), {
      code: 'UND_ERR_CONNECT_TIMEOUT',
    });
    const slow = providerWith(() =>
      Promise.reject(new TypeError('fetch failed', { cause: timeout })),
    );
    const timedOut = await slow.provider.generateStructured(REQUEST).catch((e: unknown) => e);
    expect(timedOut).toMatchObject({ kind: 'unavailable', details: { networkTimeout: true } });
    expect(slow.captured).toHaveLength(1);
  });

  it('maps an aborted signal to aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const { provider } = providerWith(() => candidate('{}'));
    await expectProviderError(
      provider.generateStructured({ ...REQUEST, signal: controller.signal }),
      'aborted',
    );
  });
});
