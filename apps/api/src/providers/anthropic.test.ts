import Anthropic from '@anthropic-ai/sdk';
import { ProviderError } from '@ai-code-reviewer/review-engine';
import { describe, expect, it } from 'vitest';
import { createAnthropicProvider } from './anthropic.js';

/** Server-sent events for a streamed Messages API response containing `text`. */
function sseMessage(text: string, stopReason = 'end_turn', model = 'claude-opus-5-5'): Response {
  const events: [string, unknown][] = [
    [
      'message_start',
      {
        type: 'message_start',
        message: {
          id: 'msg_test',
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      },
    ],
    [
      'content_block_start',
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ],
    [
      'content_block_delta',
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    ],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    [
      'message_delta',
      {
        type: 'message_delta',
        delta: { stop_reason: stopReason, stop_sequence: null },
        usage: { output_tokens: 5 },
      },
    ],
    ['message_stop', { type: 'message_stop' }],
  ];
  const body = events
    .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    .join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function errorResponse(status: number, type: string): Response {
  return new Response(JSON.stringify({ type: 'error', error: { type, message: 'detail' } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

interface Captured {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

/** Real SDK client whose HTTP layer is replaced: nothing leaves the process. */
function providerWith(
  respond: () => Response | Promise<Response>,
  overrides: Partial<Parameters<typeof createAnthropicProvider>[0]> = {},
) {
  const captured: Captured[] = [];
  const client = new Anthropic({
    apiKey: 'test-key',
    maxRetries: 0,
    fetch: async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      captured.push({
        url,
        headers: new Headers(init?.headers),
        body: (typeof init?.body === 'string' ? JSON.parse(init.body) : {}) as Record<
          string,
          unknown
        >,
      });
      return respond();
    },
  });
  const provider = createAnthropicProvider({
    client,
    model: 'claude-opus-5-5',
    effort: 'high',
    maxOutputTokens: 32_000,
    refusalFallback: true,
    ...overrides,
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

describe('Anthropic provider', () => {
  it('sends a streamed structured-output request and returns the parsed JSON', async () => {
    const { provider, captured } = providerWith(() => sseMessage('{"ok":true}'));

    const result = await provider.generateStructured(REQUEST);

    expect(result).toEqual({ output: { ok: true }, model: 'claude-opus-5-5' });
    const [call] = captured;
    expect(call?.url).toContain('/v1/messages');
    expect(call?.body).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 32_000,
      stream: true,
      system: 'system prompt',
      messages: [{ role: 'user', content: 'review this' }],
      output_config: {
        effort: 'high',
        format: { type: 'json_schema', schema: REQUEST.jsonSchema },
      },
      fallbacks: 'default',
    });
    expect(call?.headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
  });

  it('omits refusal fallback when disabled or unsupported by the model', async () => {
    const disabled = providerWith(() => sseMessage('{}'), { refusalFallback: false });
    await disabled.provider.generateStructured(REQUEST);
    expect(disabled.captured[0]?.body).not.toHaveProperty('fallbacks');

    const otherModel = providerWith(() => sseMessage('{}', 'end_turn', 'claude-haiku-4-5'), {
      model: 'claude-haiku-4-5',
    });
    await otherModel.provider.generateStructured(REQUEST);
    expect(otherModel.captured[0]?.body).not.toHaveProperty('fallbacks');
    expect(otherModel.captured[0]?.headers.get('anthropic-beta')).toBeNull();
  });

  it('reports the model that actually served the request', async () => {
    const { provider } = providerWith(() => sseMessage('{}', 'end_turn', 'claude-opus-5'));
    await expect(provider.generateStructured(REQUEST)).resolves.toMatchObject({
      model: 'claude-opus-5',
    });
  });

  it.each([
    ['refusal', 'refused'],
    ['max_tokens', 'truncated'],
  ])('maps stop_reason %s to %s', async (stopReason, kind) => {
    const { provider } = providerWith(() => sseMessage('{"partial":', stopReason));
    await expectProviderError(provider.generateStructured(REQUEST), kind);
  });

  it('reports non-JSON text as invalid_output', async () => {
    const { provider } = providerWith(() => sseMessage('not json'));
    await expectProviderError(provider.generateStructured(REQUEST), 'invalid_output');
  });

  it.each([
    [401, 'authentication_error', 'auth'],
    [403, 'permission_error', 'auth'],
    [429, 'rate_limit_error', 'rate_limited'],
    [400, 'invalid_request_error', 'bad_request'],
    [404, 'not_found_error', 'bad_request'],
    [500, 'api_error', 'unavailable'],
    [529, 'overloaded_error', 'unavailable'],
  ])('maps HTTP %i (%s) to %s and reports the status', async (status, type, kind) => {
    const { provider, captured } = providerWith(() => errorResponse(status, type));
    const error = await provider.generateStructured(REQUEST).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind, details: { status } });
    expect(captured).toHaveLength(1);
  });

  it('maps an empty credit balance to quota, not a bad request', async () => {
    const { provider } = providerWith(
      () =>
        new Response(
          JSON.stringify({
            type: 'error',
            error: {
              type: 'invalid_request_error',
              message: 'Your credit balance is too low to access the Anthropic API.',
            },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        ),
    );
    const error = await provider.generateStructured(REQUEST).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: 'quota', details: { status: 400 } });
  });

  it('maps network failures to unavailable, marking timeouts', async () => {
    const { provider } = providerWith(() => Promise.reject(new TypeError('fetch failed')));
    const error = await provider.generateStructured(REQUEST).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: 'unavailable' });
    expect((error as ProviderError).details.networkTimeout).toBeUndefined();

    const timeout = new Anthropic.APIConnectionTimeoutError();
    const slow = providerWith(() => Promise.reject(timeout));
    const timedOut = await slow.provider.generateStructured(REQUEST).catch((e: unknown) => e);
    expect(timedOut).toMatchObject({ kind: 'unavailable', details: { networkTimeout: true } });
  });

  it('maps an aborted signal to aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const { provider } = providerWith(() => sseMessage('{}'));
    await expectProviderError(
      provider.generateStructured({ ...REQUEST, signal: controller.signal }),
      'aborted',
    );
  });
});
