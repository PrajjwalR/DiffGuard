import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

describe('loadConfig', () => {
  it('applies defaults when variables are absent', () => {
    expect(loadConfig({})).toEqual({
      HOST: '127.0.0.1',
      PORT: 3001,
      LOG_LEVEL: 'info',
      AI_PROVIDER: 'anthropic',
      ANTHROPIC_API_KEY: undefined,
      GEMINI_API_KEY: undefined,
      AI_REVIEW_MODEL: undefined,
      AI_REVIEW_EFFORT: 'high',
      AI_REVIEW_TIMEOUT_MS: 180_000,
      AI_REVIEW_MAX_OUTPUT_TOKENS: 32_000,
      AI_REVIEW_REFUSAL_FALLBACK: true,
    });
  });

  it('treats an empty API key as not configured', () => {
    expect(loadConfig({ ANTHROPIC_API_KEY: '  ' }).ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('parses AI review settings', () => {
    expect(
      loadConfig({
        ANTHROPIC_API_KEY: 'test-key',
        AI_REVIEW_MODEL: 'claude-sonnet-5-5',
        AI_REVIEW_EFFORT: 'medium',
        AI_REVIEW_TIMEOUT_MS: '60000',
        AI_REVIEW_REFUSAL_FALLBACK: 'false',
      }),
    ).toMatchObject({
      ANTHROPIC_API_KEY: 'test-key',
      AI_REVIEW_MODEL: 'claude-sonnet-5-5',
      AI_REVIEW_EFFORT: 'medium',
      AI_REVIEW_TIMEOUT_MS: 60_000,
      AI_REVIEW_REFUSAL_FALLBACK: false,
    });
  });

  it('accepts the gemini provider with its own key', () => {
    expect(loadConfig({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'g-key' })).toMatchObject({
      AI_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'g-key',
    });
  });

  it('rejects unsupported providers, efforts, and out-of-range limits', () => {
    expect(() => loadConfig({ AI_PROVIDER: 'other' })).toThrow(/AI_PROVIDER/);
    expect(() => loadConfig({ AI_REVIEW_EFFORT: 'extreme' })).toThrow(/AI_REVIEW_EFFORT/);
    expect(() => loadConfig({ AI_REVIEW_TIMEOUT_MS: '500' })).toThrow(/AI_REVIEW_TIMEOUT_MS/);
    expect(() => loadConfig({ AI_REVIEW_REFUSAL_FALLBACK: 'yes' })).toThrow(
      /AI_REVIEW_REFUSAL_FALLBACK/,
    );
  });

  it('never includes the API key in validation error messages', () => {
    const error: unknown = (() => {
      try {
        loadConfig({ ANTHROPIC_API_KEY: 'sk-secret', PORT: 'abc' });
        return undefined;
      } catch (caught) {
        return caught;
      }
    })();
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/PORT/);
    expect((error as Error).message).not.toContain('sk-secret');
  });

  it('coerces PORT from a string', () => {
    expect(loadConfig({ PORT: '4000' }).PORT).toBe(4000);
  });

  it('rejects an out-of-range PORT', () => {
    expect(() => loadConfig({ PORT: '70000' })).toThrow(/Invalid environment configuration/);
  });

  it('rejects an unknown LOG_LEVEL', () => {
    expect(() => loadConfig({ LOG_LEVEL: 'verbose' })).toThrow(/LOG_LEVEL/);
  });
});
