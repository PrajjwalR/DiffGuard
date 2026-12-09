import type { DiffResult, ReviewResult } from '@ai-code-reviewer/shared';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

const SHA_BASE = 'a'.repeat(40);
const SHA_HEAD = 'b'.repeat(40);
const PRICE_A = 'export const price = (n: number) => n * 2;\n';
const PRICE_B = 'export const price = (n: number) => String(n * 2);\n';
const CART_A = "import { price } from './price';\nexport const total = price(1) + 1;\n";
const CART_B = "import { price } from './price';\nexport const total = price(1) + 2;\n";

const PR = {
  number: 9,
  title: 'Prices as strings',
  state: 'open',
  html_url: 'https://github.com/shop/app/pull/9',
  changed_files: 2,
  user: { login: 'dev' },
  base: { ref: 'main', sha: SHA_BASE, repo: { full_name: 'shop/app' } },
  head: { ref: 'feature', sha: SHA_HEAD, repo: { full_name: 'shop/app' } },
};
const FILES = [
  { filename: 'src/price.ts', status: 'modified', additions: 1, deletions: 1 },
  { filename: 'src/cart.ts', status: 'modified', additions: 1, deletions: 1 },
];
const CONTENT: Record<string, string> = {
  [`${SHA_BASE}:src/price.ts`]: PRICE_A,
  [`${SHA_HEAD}:src/price.ts`]: PRICE_B,
  [`${SHA_BASE}:src/cart.ts`]: CART_A,
  [`${SHA_HEAD}:src/cart.ts`]: CART_B,
};

const diffFor = (fileName: string, line: string, added: string): DiffResult => ({
  fileName,
  language: 'typescript',
  hasChanges: true,
  minimal: true,
  contextLines: 3,
  original: { lineCount: 2, lineEnding: 'lf', endsWithNewline: true },
  modified: { lineCount: 2, lineEnding: 'lf', endsWithNewline: true },
  stats: { additions: 1, deletions: 1, hunks: 1 },
  hunks: [
    {
      oldStart: 2,
      oldLines: 1,
      newStart: 2,
      newLines: 1,
      lines: [
        { type: 'removed', content: line, oldLineNumber: 2, newLineNumber: null },
        { type: 'added', content: added, oldLineNumber: null, newLineNumber: 2 },
      ],
    },
  ],
});

const RESULT: ReviewResult = {
  status: 'completed',
  summary: {
    overallAssessment: 'price now returns a string, so cart concatenates.',
    majorRisk: 'Totals become strings.',
    totalFindings: 1,
    bySeverity: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
    missingContext: [],
    requestedFiles: [],
  },
  findings: [
    {
      id: 'F1',
      title: 'cart concatenates a string price',
      severity: 'high',
      category: 'regression',
      summary: 'total becomes "21" + 2.',
      explanation: 'price returns a string now.',
      whyIncorrect: 'Arithmetic on strings concatenates.',
      trigger: 'Any checkout.',
      impact: 'Wrong totals.',
      fileName: 'src/cart.ts',
      location: { precision: 'exact', side: 'modified', startLine: 2, endLine: 2 },
      evidence: 'export const total = price(1) + 2;',
      evidenceVerified: true,
      remediation: 'Return a number.',
      confidence: 'high',
      origin: 'cross_file',
      related: [],
    },
  ],
  metadata: {
    fileName: 'src/price.ts',
    language: 'typescript',
    scope: 'with_context',
    context: null,
    repository: null,
    focus: 'general',
    changes: [
      {
        fileName: 'src/price.ts',
        language: 'typescript',
        additions: 1,
        deletions: 1,
        hasChanges: true,
      },
      {
        fileName: 'src/cart.ts',
        language: 'typescript',
        additions: 1,
        deletions: 1,
        hasChanges: true,
      },
    ],
    analysisComplete: true,
    discardedFindings: 0,
    limitations: ['Multi-file review: 2 changed files were reviewed together in one request.'],
    provider: 'fake',
    model: 'fake-model',
    promptVersion: 'review-multi-v1',
    durationMs: 10,
  },
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const urlOf = (input: RequestInfo | URL) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

function mockNetwork() {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(urlOf(input), 'http://localhost');
    const body =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as { fileName?: string }) : {};
    if (url.pathname === '/api/health') {
      return Promise.resolve(
        json({ status: 'ok', service: 'api', uptimeSeconds: 1, timestamp: '2026-01-01T00:00:00Z' }),
      );
    }
    if (url.pathname === '/api/compare') {
      return Promise.resolve(
        json(
          body.fileName === 'src/cart.ts'
            ? diffFor(
                'src/cart.ts',
                'export const total = price(1) + 1;',
                'export const total = price(1) + 2;',
              )
            : diffFor(
                'src/price.ts',
                'export const price = (n: number) => n * 2;',
                'export const price = (n: number) => String(n * 2);',
              ),
        ),
      );
    }
    if (url.pathname === '/api/review') return Promise.resolve(json(RESULT));
    if (url.host === 'api.github.com') {
      if (url.pathname === '/repos/shop/app/pulls/9') return Promise.resolve(json(PR));
      if (url.pathname === '/repos/shop/app/pulls/9/files') return Promise.resolve(json(FILES));
      const content = /^\/repos\/shop\/app\/contents\/(.+)$/.exec(url.pathname);
      const text = content ? CONTENT[`${url.searchParams.get('ref')}:${content[1]}`] : undefined;
      return Promise.resolve(text === undefined ? json({}, 404) : new Response(text));
    }
    return Promise.reject(new Error(`Unexpected request to ${url.href}`));
  });
  vi.stubGlobal('fetch', fetchMock);
  const bodies = (path: string) =>
    fetchMock.mock.calls
      .filter(([input]) => urlOf(input) === path)
      .map(([, init]) =>
        typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
      );
  return { bodies };
}

describe('multi-file review (Stage 8.3)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reviews several pull request files together in one request, with a tab per file', async () => {
    const api = mockNetwork();
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole('button', { name: 'GitHub PR' }));
    const panel = await screen.findByRole('region', { name: 'GitHub pull request' });
    await user.type(
      within(panel).getByLabelText('Pull request URL'),
      'https://github.com/shop/app/pull/9',
    );
    await user.click(within(panel).getByRole('button', { name: 'Load pull request' }));
    await within(panel).findByRole('list', { name: 'Pull request files' });

    const together = within(panel).getByRole('button', { name: /together$/ });
    expect(together).toBeDisabled();
    await user.click(within(panel).getByRole('checkbox', { name: 'Review src/price.ts together' }));
    await user.click(within(panel).getByRole('checkbox', { name: 'Review src/cart.ts together' }));
    await user.click(within(panel).getByRole('button', { name: 'Review 2 files together' }));

    expect(
      await screen.findByText(/Loaded 2 changed files \(shop\/app#9\) to review together/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/File name/)).toHaveValue('src/price.ts');
    const strip = screen.getByRole('region', { name: 'Changed files reviewed together' });
    expect(strip).toHaveTextContent('Reviewed together: 2 changed files');
    expect(within(strip).getByText('src/cart.ts')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Compare' }));
    const tabs = await screen.findByRole('tablist', { name: 'Changed files' });
    expect(
      within(tabs)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['src/price.ts+1 −1', 'src/cart.ts+1 −1']);
    expect(api.bodies('/api/compare')).toHaveLength(2);

    const review = screen.getByRole('region', { name: 'AI review' });
    expect(
      within(review).getByText(/Sends both versions of all 2 changed files/),
    ).toBeInTheDocument();
    await user.click(within(review).getByRole('button', { name: 'Review with AI' }));
    await within(review).findByText('1 finding');
    const [body] = api.bodies('/api/review') as {
      fileName: string;
      additionalChanges: unknown[];
    }[];
    expect(body?.fileName).toBe('src/price.ts');
    expect(body?.additionalChanges).toEqual([
      { fileName: 'src/cart.ts', original: CART_A, modified: CART_B },
    ]);

    // The second file's tab counts its finding; jumping to the finding shows that file.
    expect(within(tabs).getByRole('tab', { name: /src\/cart\.ts/ })).toHaveTextContent('1');
    await user.click(within(review).getByRole('button', { name: 'Jump to the code for F1' }));
    expect(within(tabs).getByRole('tab', { name: /src\/cart\.ts/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByRole('region', { name: 'Comparison result' })).toHaveTextContent(
      'export const total = price(1) + 2;',
    );

    // Removing a file makes the comparison stale.
    await user.click(
      within(strip).getByRole('button', { name: 'Remove src/cart.ts from this review' }),
    );
    expect(screen.queryByRole('region', { name: 'Changed files reviewed together' })).toBeNull();
    expect(
      within(screen.getByRole('region', { name: 'AI review' })).getByText(
        'The inputs changed since this comparison. Compare again to review the current code.',
      ),
    ).toBeInTheDocument();
  });
});
