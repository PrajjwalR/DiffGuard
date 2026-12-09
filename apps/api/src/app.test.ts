import { apiErrorResponseSchema, healthResponseSchema } from '@ai-code-reviewer/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';

describe('API app', () => {
  const app = buildApp({ LOG_LEVEL: 'silent' });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/health returns a response matching the shared schema', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/health' });

    expect(response.statusCode).toBe(200);
    const body = healthResponseSchema.parse(response.json());
    expect(body.status).toBe('ok');
  });

  it('unknown routes return a 404 in the shared error shape', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/does-not-exist' });

    expect(response.statusCode).toBe(404);
    expect(apiErrorResponseSchema.parse(response.json()).error.code).toBe('NOT_FOUND');
  });
});

describe('API error handling', () => {
  it('hides internal error details for 5xx responses', async () => {
    const app = buildApp({ LOG_LEVEL: 'silent' });
    app.get('/boom', () => {
      throw new Error('database password is hunter2');
    });

    const response = await app.inject({ method: 'GET', url: '/boom' });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
    });
    await app.close();
  });

  it('preserves status and message for 4xx errors', async () => {
    const app = buildApp({ LOG_LEVEL: 'silent' });
    app.get('/teapot', () => {
      throw Object.assign(new Error('Not a coffee pot'), { statusCode: 418, code: 'TEAPOT' });
    });

    const response = await app.inject({ method: 'GET', url: '/teapot' });

    expect(response.statusCode).toBe(418);
    expect(response.json()).toEqual({ error: { code: 'TEAPOT', message: 'Not a coffee pot' } });
    await app.close();
  });

  it('GET /api/health reports the AI provider and model when given, without credentials', async () => {
    const withAi = buildApp(
      { LOG_LEVEL: 'silent' },
      { aiStatus: { provider: 'gemini', model: 'gemini-3.5-flash-lite', configured: true } },
    );
    try {
      const response = await withAi.inject({ method: 'GET', url: '/api/health' });
      const body = healthResponseSchema.parse(response.json());
      expect(body.ai).toEqual({
        provider: 'gemini',
        model: 'gemini-3.5-flash-lite',
        configured: true,
      });
      expect(response.body).not.toMatch(/key/i);
    } finally {
      await withAi.close();
    }
  });
});
