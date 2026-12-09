import { apiErrorResponseSchema, COMPARE_LIMITS, diffResultSchema } from '@ai-code-reviewer/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';

describe('POST /api/compare', () => {
  const app = buildApp({ LOG_LEVEL: 'silent' });

  afterAll(async () => {
    await app.close();
  });

  const compare = (payload: unknown) =>
    app.inject({ method: 'POST', url: '/api/compare', payload: payload as object });

  const expectError = (body: unknown, code: string) => {
    const parsed = apiErrorResponseSchema.parse(body);
    expect(parsed.error.code).toBe(code);
    return parsed.error.message;
  };

  it('returns a structured diff matching the shared schema', async () => {
    const response = await compare({
      original: 'const a = 1;\nconst b = 2;\n',
      modified: 'const a = 1;\nconst b = 3;\n',
      fileName: 'src/values.ts',
    });

    expect(response.statusCode).toBe(200);
    const result = diffResultSchema.parse(response.json());
    expect(result).toMatchObject({
      fileName: 'src/values.ts',
      language: 'typescript',
      hasChanges: true,
      stats: { additions: 1, deletions: 1, hunks: 1 },
    });
  });

  it('returns a no-change result for identical input', async () => {
    const response = await compare({ original: 'x\n', modified: 'x\n' });
    expect(response.statusCode).toBe(200);
    expect(diffResultSchema.parse(response.json())).toMatchObject({ hasChanges: false, hunks: [] });
  });

  it('rejects a missing version with VALIDATION_ERROR naming the field', async () => {
    const response = await compare({ original: 'x' });
    expect(response.statusCode).toBe(400);
    expect(expectError(response.json(), 'VALIDATION_ERROR')).toContain('modified');
  });

  it('rejects wrong types and unknown fields', async () => {
    expect((await compare({ original: 1, modified: 'x' })).statusCode).toBe(400);
    const unknownField = await compare({ original: 'x', modified: 'y', admin: true });
    expect(unknownField.statusCode).toBe(400);
    expectError(unknownField.json(), 'VALIDATION_ERROR');
  });

  it('rejects a version over the character limit', async () => {
    const response = await compare({
      original: 'x'.repeat(COMPARE_LIMITS.maxCharsPerVersion + 1),
      modified: '',
    });
    expect(response.statusCode).toBe(400);
    expect(expectError(response.json(), 'VALIDATION_ERROR')).toContain('original');
  });

  it('rejects a body larger than the route limit with PAYLOAD_TOO_LARGE', async () => {
    const response = await compare({ original: 'x'.repeat(5 * 1024 * 1024), modified: '' });
    expect(response.statusCode).toBe(413);
    expectError(response.json(), 'PAYLOAD_TOO_LARGE');
  });

  it('rejects malformed JSON without leaking framework error codes', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/compare',
      headers: { 'content-type': 'application/json' },
      payload: '{"original": ',
    });
    expect(response.statusCode).toBe(400);
    expectError(response.json(), 'BAD_REQUEST');
  });

  it('rejects a plain-text body as invalid input', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/compare',
      headers: { 'content-type': 'text/plain' },
      payload: 'hello',
    });
    expect(response.statusCode).toBe(400);
    expectError(response.json(), 'VALIDATION_ERROR');
  });

  it('rejects an unsupported content type', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/compare',
      headers: { 'content-type': 'application/xml' },
      payload: '<a/>',
    });
    expect(response.statusCode).toBe(415);
    expectError(response.json(), 'UNSUPPORTED_MEDIA_TYPE');
  });

  it('adds word-level changes only when wordDiff is requested', async () => {
    const body = {
      original: 'const total = price * (1 - percent / 100);\n',
      modified: 'const total = price * (percent / 100);\n',
    };
    const plain = diffResultSchema.parse((await compare(body)).json());
    expect(plain.hunks.flatMap((h) => h.lines).some((line) => 'changes' in line)).toBe(false);

    const detailed = diffResultSchema.parse((await compare({ ...body, wordDiff: true })).json());
    const removed = detailed.hunks.flatMap((h) => h.lines).find((line) => line.type === 'removed');
    expect(removed).toMatchObject({ changes: [{ start: 23, end: 27 }] });
  });

  it('rejects a non-boolean wordDiff', async () => {
    const response = await compare({ original: 'a', modified: 'b', wordDiff: 'yes' });
    expect(response.statusCode).toBe(400);
    expectError(response.json(), 'VALIDATION_ERROR');
  });
});
