import { apiErrorResponseSchema, reviewResultSchema } from '@ai-code-reviewer/shared';
import type { AiProvider, StructuredGenerationRequest } from '@ai-code-reviewer/review-engine';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';

const ORIGINAL = 'export function total(a: number) {\n  return a + 1;\n}\n';
const MODIFIED = 'export function total(a: number) {\n  return a - 1;\n}\n';
const CART = "import { total } from './total';\nexport const pay = () => total(2);\n";

const MAP = {
  changedPath: 'src/total.ts',
  entries: [
    {
      path: 'src/cart.ts',
      role: 'source',
      availability: 'available',
      relations: [{ kind: 'imports_changed_file', via: null, uncertain: false }],
    },
    {
      path: 'src/checkout.ts',
      role: 'source',
      availability: 'available',
      relations: [{ kind: 'imports_related', via: 'src/cart.ts', uncertain: false }],
    },
  ],
  omittedEntries: 0,
};

const BODY = {
  original: ORIGINAL,
  modified: MODIFIED,
  fileName: 'src/total.ts',
  mode: 'repository',
  repository: MAP,
  context: [{ path: 'src/cart.ts', content: CART }],
};

function fakeProvider(output: unknown) {
  const requests: StructuredGenerationRequest[] = [];
  const provider: AiProvider = {
    name: 'fake',
    model: 'fake-model',
    generateStructured(request) {
      requests.push(request);
      return Promise.resolve({ output, model: 'fake-model' });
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

const messageOf = (body: string) => apiErrorResponseSchema.parse(JSON.parse(body)).error.message;

describe('POST /api/review in repository mode', () => {
  it('reviews with the repository map and returns validated file requests', async () => {
    const { provider, requests } = fakeProvider({
      overallAssessment: 'total now subtracts.',
      majorRisk: null,
      missingContext: ['Whether checkout.ts charges the value of pay().'],
      findings: [],
      requestedFiles: [
        { path: 'src/checkout.ts', reason: 'Whether checkout charges pay().' },
        { path: 'src/elsewhere.ts', reason: 'Not in the map.' },
      ],
    });
    const response = await post('/api/review', BODY, provider);
    expect(response.statusCode).toBe(200);
    const result = reviewResultSchema.parse(response.json());
    expect(result.metadata.scope).toBe('repository');
    expect(result.metadata.promptVersion).toBe('review-repo-v2');
    expect(result.summary.requestedFiles).toEqual([
      { path: 'src/checkout.ts', reason: 'Whether checkout charges pay().' },
    ]);
    expect(requests[0]?.userMessage).toContain('[not supplied] src/checkout.ts');
  });

  it.each([
    ['repository mode without a map', { ...BODY, repository: undefined }, /needs a repository map/],
    ['a map outside repository mode', { ...BODY, mode: undefined }, /only accepted in repository/],
    [
      'a path that leaves the folder',
      {
        ...BODY,
        repository: { ...MAP, entries: [{ ...MAP.entries[0], path: '../outside.ts' }] },
      },
      /"\." or "\.\." segments/,
    ],
    [
      'a map over 8,000 characters',
      {
        ...BODY,
        repository: {
          ...MAP,
          entries: Array.from({ length: 150 }, (_, i) => ({
            ...MAP.entries[0],
            path: `src/a/very/long/folder/name/module-number-${i}.ts`,
          })),
        },
      },
      /at most 8,000 characters/,
    ],
    [
      'context plus map over 150,000 characters',
      {
        ...BODY,
        context: [0, 1, 2].map((i) => ({ path: `src/big${i}.ts`, content: 'x'.repeat(50_000) })),
      },
      /may total at most 150,000 characters/,
    ],
  ])('rejects %s with 400 before any AI call', async (_, payload, message) => {
    const { provider, requests } = fakeProvider({});
    const response = await post('/api/review', payload, provider);
    expect(response.statusCode).toBe(400);
    expect(messageOf(response.body)).toMatch(message);
    expect(requests).toHaveLength(0);
  });
});

describe('POST /api/context/prepare in repository mode', () => {
  it('accepts the map and prepares context for free', async () => {
    const response = await post('/api/context/prepare', BODY);
    expect(response.statusCode).toBe(200);
    expect(response.json<{ totals: { includedFiles: number } }>().totals.includedFiles).toBe(1);
  });

  it('enforces the same map rules as a review', async () => {
    const response = await post('/api/context/prepare', { ...BODY, mode: 'files' });
    expect(response.statusCode).toBe(400);
  });
});
