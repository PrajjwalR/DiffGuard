import {
  apiErrorResponseSchema,
  healthResponseSchema,
  providerCheckResponseSchema,
  reviewResultSchema,
} from '@ai-code-reviewer/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { startFakeProviderServer } from './test/fake-provider-server.js';
import type { FakeProviderServer } from './test/fake-provider-server.js';

/**
 * Bring Your Own Key (ADR-057), end to end through the real routes and
 * provider adapters against a local fake provider: the user's key reaches only
 * the provider, in a header, and never a response, an error, a log line, or
 * another user's request.
 */

// Distinctive fake keys, so any leak is easy to find.
const KEY_A = 'test-key-user-a-not-real-0000';
const KEY_B = 'test-key-user-b-not-real-1111';
const BAD_KEY = 'test-key-revoked-not-real-2222';
const ANTHROPIC_KEY = 'test-key-anthropic-c-not-real-3333';
const COMPATIBLE_KEY = 'test-key-compatible-d-not-real-5555';

const COMPATIBLE_PROVIDERS = [
  'openai',
  'openrouter',
  'deepseek',
  'xai',
  'mistral',
  'groq',
  'together',
  'fireworks',
] as const;

const BODY = {
  original: 'function total(items) {\n  return items.reduce((s, i) => s + i.price, 0);\n}\n',
  modified: 'function total(items) {\n  return items.reduce((s, i) => s + i.price);\n}\n',
  fileName: 'total.js',
};

let fake: FakeProviderServer;
const logLines: string[] = [];

beforeAll(async () => {
  fake = await startFakeProviderServer([KEY_A, KEY_B, ANTHROPIC_KEY, COMPATIBLE_KEY]);
});
afterAll(async () => {
  await fake.close();
});

function app() {
  const config = loadConfig({
    AI_KEY_SOURCE: 'user',
    AI_PROVIDER: 'gemini',
    LOG_LEVEL: 'trace',
    GEMINI_BASE_URL: `${fake.baseUrl}/gemini`,
    ANTHROPIC_BASE_URL: `${fake.baseUrl}/anthropic`,
    ...Object.fromEntries(
      COMPATIBLE_PROVIDERS.map((provider) => [
        `${provider.toUpperCase()}_BASE_URL`,
        `${fake.baseUrl}/${provider}`,
      ]),
    ),
  });
  return buildApp(config, {
    userKeys: config,
    retryBaseDelayMs: 0,
    aiStatus: {
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      configured: false,
      keySource: 'user',
    },
    logStream: {
      write: (line) => {
        logLines.push(line);
      },
    },
  });
}

const keyHeaders = (key: string, provider = 'gemini', model = 'gemini-3.5-flash-lite') => ({
  'x-ai-provider': provider,
  'x-ai-api-key': key,
  'x-ai-model': model,
});

async function inject(
  method: 'GET' | 'POST',
  url: string,
  headers: Record<string, string>,
  payload?: object,
) {
  const instance = app();
  try {
    return await instance.inject({ method, url, headers, ...(payload ? { payload } : {}) });
  } finally {
    await instance.close();
  }
}

describe('Bring Your Own Key', () => {
  it('reviews with the user key, sent to the provider only in a header', async () => {
    fake.requests.length = 0;
    const response = await inject('POST', '/api/review', keyHeaders(KEY_A), BODY);
    expect(response.statusCode).toBe(200);
    const result = reviewResultSchema.parse(response.json());
    expect(result.metadata.provider).toBe('gemini');
    expect(result.metadata.model).toBe('gemini-3.5-flash-lite');

    const [call] = fake.requests;
    expect(call?.url).toBe('/gemini/models/gemini-3.5-flash-lite:generateContent');
    expect(call?.headers['x-goog-api-key']).toBe(KEY_A);
    expect(call?.url).not.toContain(KEY_A);
    expect(response.body).not.toContain(KEY_A);
  });

  it('keeps users apart: each request uses its own key and nothing is remembered', async () => {
    fake.requests.length = 0;
    await inject('POST', '/api/review', keyHeaders(KEY_A), BODY);
    await inject('POST', '/api/review', keyHeaders(KEY_B), BODY);
    expect(fake.requests.map((request) => request.headers['x-goog-api-key'])).toEqual([
      KEY_A,
      KEY_B,
    ]);

    // A request without a key never borrows an earlier user's key.
    const anonymous = await inject('POST', '/api/review', {}, BODY);
    expect(anonymous.statusCode).toBe(401);
    expect(apiErrorResponseSchema.parse(anonymous.json()).error.code).toBe('API_KEY_REQUIRED');
    expect(fake.requests).toHaveLength(2);
  });

  it('reports a rejected key as the user’s to fix, without echoing it', async () => {
    const response = await inject('POST', '/api/review', keyHeaders(BAD_KEY), BODY);
    expect(response.statusCode).toBe(401);
    expect(apiErrorResponseSchema.parse(response.json()).error).toEqual({
      code: 'PROVIDER_AUTH_FAILED',
      message:
        'The AI provider rejected your API key. Check or replace it in AI provider settings.',
      retryable: false,
    });
    expect(response.body).not.toContain(BAD_KEY);
  });

  it.each([
    [{ 'x-ai-api-key': KEY_A }, 'INVALID_PROVIDER'],
    [{ 'x-ai-provider': 'ollama', 'x-ai-api-key': KEY_A }, 'INVALID_PROVIDER'],
    [{ 'x-ai-provider': 'openai', 'x-ai-api-key': KEY_A }, 'INVALID_MODEL'],
    [{ ...keyHeaders(KEY_A), 'x-ai-model': 'a/../b' }, 'INVALID_MODEL'],
    [{ 'x-ai-provider': 'gemini', 'x-ai-api-key': 'has spaces in it' }, 'INVALID_API_KEY_FORMAT'],
    [{ 'x-ai-provider': 'gemini', 'x-ai-api-key': 'short' }, 'INVALID_API_KEY_FORMAT'],
    [{ ...keyHeaders(KEY_A), 'x-ai-model': '../../etc/passwd' }, 'INVALID_MODEL'],
  ])(
    'rejects malformed key headers %j with %s before calling any provider',
    async (headers, code) => {
      fake.requests.length = 0;
      const response = await inject('POST', '/api/review', headers, BODY);
      expect(response.statusCode).toBe(400);
      expect(apiErrorResponseSchema.parse(response.json()).error.code).toBe(code);
      expect(response.body).not.toContain(KEY_A);
      expect(fake.requests).toHaveLength(0);
    },
  );

  it('investigations use the user key too', async () => {
    fake.requests.length = 0;
    const response = await inject('POST', '/api/investigate', keyHeaders(KEY_B), {
      review: BODY,
      finding: {
        id: 'F1',
        title: 'reduce without an initial value',
        severity: 'high',
        category: 'logic',
        summary: 'Empty lists throw.',
        explanation: 'No initial value.',
        whyIncorrect: 'reduce throws on [].',
        trigger: 'Empty cart.',
        impact: 'Crash.',
        fileName: 'total.js',
        location: { precision: 'exact', side: 'modified', startLine: 2, endLine: 2 },
        evidence: 'return items.reduce((s, i) => s + i.price);',
        evidenceVerified: true,
        remediation: 'Pass 0.',
        confidence: 'high',
        origin: 'changed_file',
        related: [],
      },
    });
    // The fake answers with a review, not an investigation: the request still went out with key B.
    expect(fake.requests[0]?.headers['x-goog-api-key']).toBe(KEY_B);
    expect(response.body).not.toContain(KEY_B);
  });

  describe('POST /api/provider/check', () => {
    it('lists the Gemini models that can review, proving the key works', async () => {
      const response = await inject('POST', '/api/provider/check', keyHeaders(KEY_A));
      expect(response.statusCode).toBe(200);
      expect(providerCheckResponseSchema.parse(response.json())).toEqual({
        provider: 'gemini',
        models: [{ id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' }],
      });
      expect(response.body).not.toContain(KEY_A);
    });

    it('lists Anthropic models with an Anthropic key', async () => {
      fake.requests.length = 0;
      const response = await inject(
        'POST',
        '/api/provider/check',
        keyHeaders(ANTHROPIC_KEY, 'anthropic', ''),
      );
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        provider: 'anthropic',
        models: [{ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }],
      });
      expect(fake.requests[0]?.headers.authorization).toBe(`Bearer ${ANTHROPIC_KEY}`);
      expect(fake.requests[0]?.url).not.toContain(ANTHROPIC_KEY);
    });

    it.each([
      [keyHeaders(BAD_KEY), 'gemini'],
      [keyHeaders('test-key-anthropic-revoked-4444', 'anthropic', ''), 'anthropic'],
    ])('reports an invalid key (%s) without echoing it', async (headers) => {
      const response = await inject('POST', '/api/provider/check', headers);
      expect(response.statusCode).toBe(401);
      expect(apiErrorResponseSchema.parse(response.json()).error.code).toBe('INVALID_API_KEY');
      expect(response.body).not.toContain(headers['x-ai-api-key']);
    });

    it('is not available with a server key', async () => {
      const instance = buildApp({ LOG_LEVEL: 'silent' });
      try {
        const response = await instance.inject({
          method: 'POST',
          url: '/api/provider/check',
          headers: keyHeaders(KEY_A),
        });
        expect(response.statusCode).toBe(409);
        expect(response.body).not.toContain(KEY_A);
      } finally {
        await instance.close();
      }
    });
  });

  describe.each(COMPATIBLE_PROVIDERS)('OpenAI-compatible provider %s (ADR-063)', (provider) => {
    const model = provider === 'openai' ? 'gpt-5-mini' : `${provider}-chat-1`;

    it('checks the key and lists only chat models', async () => {
      fake.requests.length = 0;
      const response = await inject(
        'POST',
        '/api/provider/check',
        keyHeaders(COMPATIBLE_KEY, provider, ''),
      );
      expect(response.statusCode).toBe(200);
      expect(providerCheckResponseSchema.parse(response.json()).models.map((m) => m.id)).toEqual([
        model,
      ]);
      for (const call of fake.requests) {
        expect(call.url.startsWith(`/${provider}/`)).toBe(true);
        expect(call.headers.authorization).toBe(`Bearer ${COMPATIBLE_KEY}`);
        expect(call.url).not.toContain(COMPATIBLE_KEY);
      }
      // OpenRouter's model list is public, so the key is proved on its own endpoint first.
      expect(fake.requests.map((call) => call.url)).toEqual(
        provider === 'openrouter'
          ? ['/openrouter/key', '/openrouter/models']
          : [`/${provider}/models`],
      );
      expect(response.body).not.toContain(COMPATIBLE_KEY);
    });

    it('reviews with the chosen model through Chat Completions', async () => {
      fake.requests.length = 0;
      const response = await inject(
        'POST',
        '/api/review',
        keyHeaders(COMPATIBLE_KEY, provider, model),
        BODY,
      );
      expect(response.statusCode).toBe(200);
      const result = reviewResultSchema.parse(response.json());
      expect(result.metadata.provider).toBe(provider);
      expect(result.metadata.model).toBe('served-model');
      expect(fake.requests.map((call) => call.url)).toEqual([`/${provider}/chat/completions`]);
      expect(response.body).not.toContain(COMPATIBLE_KEY);
    });

    it('reports a rejected key as the user’s to fix', async () => {
      const headers = keyHeaders('test-key-compatible-revoked-6666', provider, model);
      const review = await inject('POST', '/api/review', headers, BODY);
      expect(review.statusCode).toBe(401);
      expect(apiErrorResponseSchema.parse(review.json()).error.code).toBe('PROVIDER_AUTH_FAILED');
      const check = await inject('POST', '/api/provider/check', headers);
      expect(check.statusCode).toBe(401);
      expect(apiErrorResponseSchema.parse(check.json()).error.code).toBe('INVALID_API_KEY');
      expect(review.body + check.body).not.toContain('test-key-compatible-revoked-6666');
    });

    it('needs a model: there is no server default to guess', async () => {
      fake.requests.length = 0;
      const response = await inject(
        'POST',
        '/api/review',
        keyHeaders(COMPATIBLE_KEY, provider, ''),
        BODY,
      );
      expect(response.statusCode).toBe(400);
      expect(apiErrorResponseSchema.parse(response.json()).error.code).toBe('INVALID_MODEL');
      expect(fake.requests).toHaveLength(0);
    });
  });

  it('switches providers between requests without carrying anything over', async () => {
    fake.requests.length = 0;
    await inject('POST', '/api/review', keyHeaders(KEY_A), BODY);
    await inject('POST', '/api/review', keyHeaders(COMPATIBLE_KEY, 'groq', 'groq-chat-1'), BODY);
    await inject(
      'POST',
      '/api/review',
      keyHeaders(ANTHROPIC_KEY, 'anthropic', 'claude-sonnet-5-5'),
      BODY,
    );
    const [gemini, groq, anthropic] = fake.requests;
    expect(gemini?.headers['x-goog-api-key']).toBe(KEY_A);
    expect(gemini?.headers.authorization).toBeUndefined();
    expect(groq?.url).toBe('/groq/chat/completions');
    expect(groq?.headers.authorization).toBe(`Bearer ${COMPATIBLE_KEY}`);
    expect(groq?.headers['x-goog-api-key']).toBeUndefined();
    expect(anthropic?.url.startsWith('/anthropic/')).toBe(true);
    expect(JSON.stringify(anthropic?.headers)).not.toContain(COMPATIBLE_KEY);
  });

  it('never falls back to a server credential from the environment', async () => {
    // The Anthropic SDK reads ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN only when no key is
    // passed; the user's key is always passed, so a server variable must never be sent.
    const saved = process.env.ANTHROPIC_AUTH_TOKEN;
    process.env.ANTHROPIC_AUTH_TOKEN = 'server-token-must-not-be-sent';
    try {
      fake.requests.length = 0;
      await inject('POST', '/api/provider/check', keyHeaders(ANTHROPIC_KEY, 'anthropic', ''));
      expect(JSON.stringify(fake.requests[0]?.headers)).not.toContain(
        'server-token-must-not-be-sent',
      );
      expect(fake.requests[0]?.headers.authorization).toBe(`Bearer ${ANTHROPIC_KEY}`);
    } finally {
      if (saved === undefined) delete process.env.ANTHROPIC_AUTH_TOKEN;
      else process.env.ANTHROPIC_AUTH_TOKEN = saved;
    }
  });

  it('reports user keys in health, with no credentials', async () => {
    const response = await inject('GET', '/api/health', {});
    expect(healthResponseSchema.parse(response.json()).ai?.keySource).toBe('user');
  });

  it('never writes a key to the logs, at the most verbose level', () => {
    const logs = logLines.join('\n');
    expect(logs.length).toBeGreaterThan(0);
    for (const key of [KEY_A, KEY_B, BAD_KEY, ANTHROPIC_KEY, COMPATIBLE_KEY]) {
      expect(logs).not.toContain(key);
    }
    expect(logs).not.toContain('test-key-compatible-revoked-6666');
  });
});
