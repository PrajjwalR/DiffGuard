import {
  apiErrorResponseSchema,
  CONTEXT_LIMITS,
  contextSummarySchema,
  reviewResultSchema,
} from '@ai-code-reviewer/shared';
import type { AiProvider, StructuredGenerationRequest } from '@ai-code-reviewer/review-engine';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';

const ORIGINAL =
  'export function calculateDiscount(price: number, percent: number) {\n  return price * (1 - percent / 100);\n}\n';
const MODIFIED =
  'export function calculateDiscount(price: number, percent: number) {\n  return price * (percent / 100);\n}\n';
const CART =
  "import { calculateDiscount } from './pricing';\nexport const total = calculateDiscount(100, 20);\n";

const BODY = {
  original: ORIGINAL,
  modified: MODIFIED,
  fileName: 'src/pricing.ts',
  context: [
    { path: 'src/cart.ts', content: CART },
    { path: 'src/version.ts', content: "export const VERSION = '1';\n" },
  ],
};

function recordingProvider(): AiProvider & { requests: StructuredGenerationRequest[] } {
  const requests: StructuredGenerationRequest[] = [];
  return {
    name: 'fake',
    model: 'fake-model',
    requests,
    generateStructured(request) {
      requests.push(request);
      return Promise.resolve({
        output: {
          overallAssessment: 'Breaks the cart total.',
          majorRisk: 'Wrong totals.',
          missingContext: [],
          findings: [
            {
              title: 'Cart total uses the discount amount as the price',
              severity: 'high',
              category: 'regression',
              summary: 's',
              explanation: 'e',
              whyIncorrect: 'w',
              trigger: 't',
              impact: 'i',
              location: { file: 'src/pricing.ts', side: 'modified', startLine: 2, endLine: 2 },
              evidence: 'return price * (percent / 100);',
              related: [
                {
                  location: { file: 'src/cart.ts', side: 'context', startLine: 2, endLine: 2 },
                  relationship: 'Uses the result as the final price',
                  evidence: 'export const total = calculateDiscount(100, 20);',
                },
              ],
              remediation: 'r',
              confidence: 'high',
            },
          ],
        },
        model: 'fake-model',
      });
    },
  };
}

async function post(url: string, payload: unknown, reviewProvider: AiProvider | null = null) {
  const app = buildApp({ LOG_LEVEL: 'silent' }, { reviewProvider });
  try {
    return await app.inject({ method: 'POST', url, payload: payload as object });
  } finally {
    await app.close();
  }
}

const errorOf = (response: { json: () => unknown }) =>
  apiErrorResponseSchema.parse(response.json()).error;

describe('POST /api/context/prepare', () => {
  it('returns the prepared context summary without any AI provider', async () => {
    const response = await post('/api/context/prepare', BODY);

    expect(response.statusCode).toBe(200);
    const summary = contextSummarySchema.parse(response.json());
    expect(summary.changedFile.changedSymbols).toEqual([
      { name: 'calculateDiscount', kind: 'function', change: 'modified' },
    ]);
    expect(summary.files.map((f) => [f.path, f.inclusion])).toEqual([
      ['src/cart.ts', 'full'],
      ['src/version.ts', 'excluded'],
    ]);
  });

  it('works for a request without context files', async () => {
    const response = await post('/api/context/prepare', { original: 'a', modified: 'b' });
    expect(response.statusCode).toBe(200);
    expect(contextSummarySchema.parse(response.json()).files).toEqual([]);
  });
});

describe('POST /api/review with context', () => {
  it('runs a context-aware review and returns cross-file findings', async () => {
    const provider = recordingProvider();
    const response = await post('/api/review', BODY, provider);

    expect(response.statusCode).toBe(200);
    const result = reviewResultSchema.parse(response.json());
    expect(result.metadata).toMatchObject({
      scope: 'with_context',
      promptVersion: 'review-context-v2',
    });
    expect(result.findings[0]).toMatchObject({
      origin: 'cross_file',
      related: [{ fileName: 'src/cart.ts', evidenceVerified: true }],
    });
    expect(provider.requests).toHaveLength(1);
  });

  it('keeps the Phase 2 request shape working (diff-only prompt and output)', async () => {
    const requests: StructuredGenerationRequest[] = [];
    const phase2Provider: AiProvider = {
      name: 'fake',
      model: 'fake-model',
      generateStructured(request) {
        requests.push(request);
        return Promise.resolve({
          output: { overallAssessment: 'Fine.', majorRisk: null, findings: [] },
          model: 'fake-model',
        });
      },
    };
    const { context: _context, ...withoutContext } = BODY;
    const response = await post('/api/review', withoutContext, phase2Provider);

    expect(response.statusCode).toBe(200);
    expect(requests[0]?.system).toMatch(/review of a single code change/);
    expect(reviewResultSchema.parse(response.json()).metadata).toMatchObject({
      scope: 'diff_only',
      context: null,
      promptVersion: 'review-v2',
    });
  });
});

describe('POST /api/review with an empty context list', () => {
  it('behaves exactly like a Phase 2 request', async () => {
    const requests: StructuredGenerationRequest[] = [];
    const phase2Provider: AiProvider = {
      name: 'fake',
      model: 'fake-model',
      generateStructured(request) {
        requests.push(request);
        return Promise.resolve({
          output: { overallAssessment: 'Fine.', majorRisk: null, findings: [] },
          model: 'fake-model',
        });
      },
    };
    const response = await post('/api/review', { ...BODY, context: [] }, phase2Provider);
    expect(response.statusCode).toBe(200);
    expect(reviewResultSchema.parse(response.json()).metadata).toMatchObject({
      scope: 'diff_only',
      context: null,
      promptVersion: 'review-v2',
    });
    expect(requests[0]?.userMessage).not.toContain('<context_file');
  });
});

describe('context validation and security (both endpoints)', () => {
  const withContext = (context: unknown) => ({ ...BODY, context });

  it.each([
    ['path traversal', [{ path: '../../etc/passwd.txt', content: 'x' }], /"\." or "\.\."/],
    ['absolute path', [{ path: '/etc/hosts.txt', content: 'x' }], /relative/],
    ['Windows drive path', [{ path: 'C:\\secrets.ts', content: 'x' }], /relative/],
    ['markup in path', [{ path: 'a"><x.ts', content: 'x' }], /may only contain/],
    ['unsupported file type', [{ path: 'logo.png', content: 'x' }], /Unsupported file type/],
    ['archive', [{ path: 'src.zip', content: 'x' }], /Unsupported file type "\.zip"/],
    ['binary content', [{ path: 'a.ts', content: 'GIF89a\u0000\u0001' }], /Binary content/],
    [
      'oversized file',
      [{ path: 'a.ts', content: 'x'.repeat(CONTEXT_LIMITS.maxCharsPerFile + 1) }],
      /at most 50,000 characters/,
    ],
    [
      'too many files',
      Array.from({ length: CONTEXT_LIMITS.maxFiles + 1 }, (_, i) => ({
        path: `f${i}.ts`,
        content: 'x',
      })),
      /At most 20 context files/,
    ],
    [
      'duplicate paths',
      [
        { path: 'src/a.ts', content: 'x' },
        { path: './src/A.ts', content: 'y' },
      ],
      /Duplicate path/,
    ],
    [
      'the changed file itself',
      [{ path: 'src/pricing.ts', content: 'x' }],
      /is the changed file itself/,
    ],
    ['extra properties', [{ path: 'a.ts', content: 'x', mode: '0777' }], /Unrecognized key/],
    ['non-array context', 'src/a.ts', /expected array/],
  ])('rejects %s with 400 before any provider call', async (_label, context, message) => {
    for (const url of ['/api/context/prepare', '/api/review']) {
      const provider = recordingProvider();
      const response = await post(url, withContext(context), provider);
      expect(response.statusCode).toBe(400);
      expect(errorOf(response)).toMatchObject({
        code: 'VALIDATION_ERROR',
        message: expect.stringMatching(message) as unknown,
      });
      expect(provider.requests).toHaveLength(0);
    }
  });

  it('rejects context that exceeds the total size limit', async () => {
    const big = 'x'.repeat(CONTEXT_LIMITS.maxCharsPerFile);
    const context = ['a', 'b', 'c', 'd'].map((name) => ({ path: `${name}.ts`, content: big }));
    const response = await post('/api/review', withContext(context), recordingProvider());
    expect(response.statusCode).toBe(400);
    expect(errorOf(response).message).toMatch(/total at most 150,000 characters/);
  });

  it('rejects oversized request bodies with 413 before parsing', async () => {
    const huge = { ...BODY, padding: 'x'.repeat(3 * 1024 * 1024) };
    const response = await post('/api/review', huge, recordingProvider());
    expect(response.statusCode).toBe(413);
  });
});

describe('server-side secret check (all context files, manual or repository)', () => {
  const withContext = (context: unknown) => ({ ...BODY, context });
  // Fake credentials, assembled at runtime so no literal token exists in the repository.
  const TOKEN = ['gh', 'p_', 'Q'.repeat(36)].join('');
  const POSSIBLE = 'const password = "hunter2hunter2";\n';

  it.each(['/api/context/prepare', '/api/review'])(
    '%s rejects a high-confidence credential even when acknowledged, without echoing it',
    async (url) => {
      const provider = recordingProvider();
      const context = [
        {
          path: 'src/ci.ts',
          content: `export const T = '${TOKEN}';\n`,
          acknowledgeSecretWarning: true,
        },
      ];
      const response = await post(url, withContext(context), provider);
      expect(response.statusCode).toBe(400);
      expect(errorOf(response).message).toMatch(/Blocked: contains a GitHub token \(line 1\)/);
      expect(response.body).not.toContain(TOKEN);
      expect(provider.requests).toHaveLength(0);
    },
  );

  it('rejects a possible secret unless the user acknowledged it', async () => {
    const provider = recordingProvider();
    const rejected = await post(
      '/api/review',
      withContext([{ path: 'src/db.ts', content: POSSIBLE }]),
      provider,
    );
    expect(rejected.statusCode).toBe(400);
    expect(errorOf(rejected).message).toMatch(/Possible secret: a hard-coded password/);
    expect(rejected.body).not.toContain('hunter2');
    expect(provider.requests).toHaveLength(0);

    const accepted = await post(
      '/api/review',
      withContext([
        { path: 'src/cart.ts', content: CART },
        { path: 'src/db.ts', content: POSSIBLE, acknowledgeSecretWarning: true },
      ]),
      provider,
    );
    expect(accepted.statusCode).toBe(200);
    expect(provider.requests).toHaveLength(1);
  });
});
