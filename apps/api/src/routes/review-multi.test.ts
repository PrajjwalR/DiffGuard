import { apiErrorResponseSchema, reviewResultSchema } from '@ai-code-reviewer/shared';
import type { AiProvider, StructuredGenerationRequest } from '@ai-code-reviewer/review-engine';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';

const BODY = {
  original: 'export const price = (n: number) => n * 2;\n',
  modified: 'export const price = (n: number) => String(n * 2);\n',
  fileName: 'src/price.ts',
  additionalChanges: [
    {
      fileName: 'src/cart.ts',
      original: "import { price } from './price';\nexport const total = price(1) + 1;\n",
      modified: "import { price } from './price';\nexport const total = price(1) + 2;\n",
    },
  ],
  context: [
    { path: 'src/total.ts', content: "import { total } from './cart';\nexport const t = total;\n" },
  ],
};

function fakeProvider() {
  const requests: StructuredGenerationRequest[] = [];
  const provider: AiProvider = {
    name: 'fake',
    model: 'fake-model',
    generateStructured(request) {
      requests.push(request);
      return Promise.resolve({
        output: { overallAssessment: 'ok', majorRisk: null, missingContext: [], findings: [] },
        model: 'fake-model',
      });
    },
  };
  return { provider, requests };
}

async function post(url: string, payload: unknown, provider: AiProvider | null = null) {
  const app = buildApp({ LOG_LEVEL: 'silent' }, { reviewProvider: provider });
  try {
    return await app.inject({ method: 'POST', url, payload: payload as object });
  } finally {
    await app.close();
  }
}

describe('multi-file reviews (Stage 8.3)', () => {
  it('reviews several changed files in one AI call', async () => {
    const { provider, requests } = fakeProvider();
    const response = await post('/api/review', BODY, provider);
    expect(response.statusCode).toBe(200);
    const result = reviewResultSchema.parse(response.json());
    expect(result.metadata.promptVersion).toBe('review-multi-v1');
    expect(result.metadata.changes.map((change) => change.fileName)).toEqual([
      'src/price.ts',
      'src/cart.ts',
    ]);
    expect(requests).toHaveLength(1);
  });

  it('prepares context for every changed file for free', async () => {
    const response = await post('/api/context/prepare', BODY);
    expect(response.statusCode).toBe(200);
    const summary = response.json<{ files: { path: string; inclusion: string }[] }>();
    // total.ts imports cart.ts (the second changed file), so it is sent.
    expect(summary.files).toEqual([expect.objectContaining({ path: 'src/total.ts' })]);
    expect(summary.files[0]?.inclusion).not.toBe('excluded');
  });

  it('rejects more than 5 changed files before any AI call', async () => {
    const { provider, requests } = fakeProvider();
    const response = await post(
      '/api/review',
      {
        ...BODY,
        additionalChanges: ['a', 'b', 'c', 'd', 'e'].map((name) => ({
          fileName: `src/${name}.ts`,
          original: 'x\n',
          modified: 'y\n',
        })),
      },
      provider,
    );
    expect(response.statusCode).toBe(400);
    expect(apiErrorResponseSchema.parse(response.json()).error.message).toMatch(
      /at most 5 changed files/,
    );
    expect(requests).toHaveLength(0);
  });
});
