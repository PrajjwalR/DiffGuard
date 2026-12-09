import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { createReviewProvider, describeAiConfig } from './index.js';

describe('describeAiConfig', () => {
  it('reports the provider default model and "not configured" without a key', () => {
    const config = loadConfig({ AI_PROVIDER: 'gemini' });
    expect(describeAiConfig(config, createReviewProvider(config))).toEqual({
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      configured: false,
      keySource: 'server',
    });
  });

  it('reports the configured model when a key is present', () => {
    const config = loadConfig({
      AI_PROVIDER: 'anthropic',
      ANTHROPIC_API_KEY: 'test-key',
      AI_REVIEW_MODEL: 'claude-sonnet-5-5',
    });
    const status = describeAiConfig(config, createReviewProvider(config));
    expect(status).toEqual({
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      configured: true,
      keySource: 'server',
    });
    expect(JSON.stringify(status)).not.toContain('test-key');
  });
});
