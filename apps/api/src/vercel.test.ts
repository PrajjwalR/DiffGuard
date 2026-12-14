import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { createVercelApp, originalUrl } from './vercel.js';

/** The Vercel Function's configuration and behaviour (ADR-062). */

const VERCEL_ENV = { VERCEL: '1', FIREBASE_PROJECT_ID: 'demo-diffguard', LOG_LEVEL: 'silent' };

describe('Vercel configuration', () => {
  it('requires accounts', () => {
    expect(() => loadConfig({ VERCEL: '1', AI_KEY_SOURCE: 'user' })).toThrow('FIREBASE_PROJECT_ID');
  });

  it('refuses the emulator, a server AI key, and an AI budget beyond the function limit', () => {
    expect(() =>
      loadConfig({ ...VERCEL_ENV, AI_KEY_SOURCE: 'user', FIREBASE_AUTH_EMULATOR_HOST: 'x:9099' }),
    ).toThrow('FIREBASE_AUTH_EMULATOR_HOST');
    expect(() => loadConfig({ ...VERCEL_ENV, AI_KEY_SOURCE: 'server' })).toThrow('AI_KEY_SOURCE');
    expect(() =>
      loadConfig({ ...VERCEL_ENV, AI_KEY_SOURCE: 'user', AI_REVIEW_TIMEOUT_MS: '290000' }),
    ).toThrow('AI_REVIEW_TIMEOUT_MS');
  });

  it('refuses provider endpoint overrides, which would redirect users’ keys (ADR-063)', () => {
    for (const name of ['GEMINI_BASE_URL', 'OPENAI_BASE_URL', 'FIREWORKS_BASE_URL']) {
      expect(() =>
        loadConfig({ ...VERCEL_ENV, AI_KEY_SOURCE: 'user', [name]: 'https://proxy.example' }),
      ).toThrow(name);
    }
  });

  it('needs both Upstash settings or neither', () => {
    expect(() => loadConfig({ UPSTASH_REDIS_REST_URL: 'https://example.upstash.io' })).toThrow(
      'UPSTASH_REDIS_REST_TOKEN',
    );
    expect(() =>
      loadConfig({
        UPSTASH_REDIS_REST_URL: 'http://example.upstash.io',
        UPSTASH_REDIS_REST_TOKEN: 't',
      }),
    ).toThrow('UPSTASH_REDIS_REST_URL');
  });
});

describe('Vercel app', () => {
  it('defaults to Bring Your Own Key and answers health for any host name', async () => {
    const app = createVercelApp(VERCEL_ENV);
    const response = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { host: 'diffguard-git-feature-someone.vercel.app' },
    });
    await app.close();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ ai: { keySource: 'user', configured: false } });
  });

  it('serves no static files and requires a token on every other API route', async () => {
    const app = createVercelApp(VERCEL_ENV);
    const compare = await app.inject({
      method: 'POST',
      url: '/api/compare',
      payload: { original: 'a', modified: 'b', fileName: 'a.ts' },
      headers: { host: 'diffguard.vercel.app' },
    });
    const page = await app.inject({ method: 'GET', url: '/', headers: { host: 'x.vercel.app' } });
    await app.close();
    expect(compare.statusCode).toBe(401);
    expect(page.statusCode).toBe(404);
  });

  it('refuses to start without accounts', () => {
    expect(() => createVercelApp({ VERCEL: '1', LOG_LEVEL: 'silent' })).toThrow(
      'FIREBASE_PROJECT_ID',
    );
  });
});

describe('original URL after the Vercel rewrite', () => {
  it.each([
    // Vercel passes the rewritten URL: the path comes back from the parameter.
    ['/api?__route=/compare', '/api/compare'],
    ['/api?__route=/health&x=1', '/api/health?x=1'],
    ['/api?x=1&__route=/provider/check', '/api/provider/check?x=1'],
    // Vercel passes the original URL: only the parameter is removed.
    ['/api/compare?__route=/compare', '/api/compare'],
    // No parameter (local tools, tests): unchanged.
    ['/api/health', '/api/health'],
    // Nothing outside /api, and no protocol-relative tricks.
    ['/api?__route=//evil.example', '/api'],
    ['/api?__route=', '/api'],
  ])('%s → %s', (input, expected) => {
    expect(originalUrl(input)).toBe(expected);
  });

  it('cannot reach a protected route without a token by rewriting the path', async () => {
    const app = createVercelApp(VERCEL_ENV);
    const response = await app.inject({
      method: 'POST',
      url: originalUrl('/api?__route=/compare'),
      payload: { original: 'a', modified: 'b', fileName: 'a.ts' },
    });
    await app.close();
    expect(response.statusCode).toBe(401);
  });
});
