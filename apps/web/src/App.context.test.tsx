import type {
  ContextSummary,
  DiffResult,
  ReviewFinding,
  ReviewResult,
} from '@ai-code-reviewer/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

const ORIGINAL =
  'export function calculateDiscount(p: number, d: number) {\n  return p * (1 - d / 100);\n}\n';
const MODIFIED =
  'export function calculateDiscount(p: number, d: number) {\n  return p * (d / 100);\n}\n';
const CART =
  "import { calculateDiscount } from './pricing';\nexport const total = calculateDiscount(100, 20);\n";

const DIFF: DiffResult = {
  fileName: 'src/pricing.ts',
  language: 'typescript',
  hasChanges: true,
  minimal: true,
  contextLines: 3,
  original: { lineCount: 3, lineEnding: 'lf', endsWithNewline: true },
  modified: { lineCount: 3, lineEnding: 'lf', endsWithNewline: true },
  stats: { additions: 1, deletions: 1, hunks: 1 },
  hunks: [
    {
      oldStart: 2,
      oldLines: 1,
      newStart: 2,
      newLines: 1,
      lines: [
        {
          type: 'removed',
          content: '  return p * (1 - d / 100);',
          oldLineNumber: 2,
          newLineNumber: null,
        },
        {
          type: 'added',
          content: '  return p * (d / 100);',
          oldLineNumber: null,
          newLineNumber: 2,
        },
      ],
    },
  ],
};

const SUMMARY: ContextSummary = {
  changedFile: {
    path: 'src/pricing.ts',
    language: 'typescript',
    analyzed: true,
    changedSymbols: [{ name: 'calculateDiscount', kind: 'function', change: 'modified' }],
  },
  files: [
    {
      path: 'src/cart.ts',
      language: 'typescript',
      role: 'source',
      chars: CART.length,
      lines: 2,
      analyzed: true,
      inclusion: 'full',
      reason: 'Uses the changed `calculateDiscount` (line 2).',
      relationships: [
        { kind: 'references_changed_symbol', symbol: 'calculateDiscount', lines: [2] },
      ],
    },
  ],
  unresolvedImports: ['./money'],
  totals: {
    suppliedFiles: 1,
    includedFiles: 1,
    excerptedFiles: 0,
    excludedFiles: 0,
    suppliedChars: CART.length,
    includedChars: CART.length,
  },
};

const CROSS_FILE: ReviewFinding = {
  id: 'F1',
  title: 'Cart total uses the discount amount as the price',
  severity: 'high',
  category: 'regression',
  summary: 'Customers are charged 20 instead of 80.',
  explanation: 'calculateDiscount now returns the discount amount.',
  whyIncorrect: 'cart.ts uses the result as the final price.',
  trigger: 'Any discounted checkout.',
  impact: 'Wrong totals.',
  fileName: 'src/pricing.ts',
  location: { precision: 'exact', side: 'modified', startLine: 2, endLine: 2 },
  evidence: 'return p * (d / 100);',
  evidenceVerified: true,
  remediation: 'Return p * (1 - d / 100).',
  confidence: 'high',
  origin: 'cross_file',
  related: [
    {
      fileName: 'src/cart.ts',
      location: { precision: 'exact', side: 'context', startLine: 2, endLine: 2 },
      relationship: 'Treats the result as the discounted price',
      evidence: 'export const total = calculateDiscount(100, 20);',
      evidenceVerified: true,
    },
  ],
};

const LOCAL: ReviewFinding = {
  ...CROSS_FILE,
  id: 'F2',
  title: 'Local-only finding',
  severity: 'low',
  origin: 'changed_file',
  related: [],
};

const RESULT: ReviewResult = {
  status: 'completed',
  summary: {
    overallAssessment: 'The change breaks the cart total.',
    majorRisk: 'Wrong totals at checkout.',
    totalFindings: 2,
    bySeverity: { critical: 0, high: 1, medium: 0, low: 1, info: 0 },
    missingContext: ['How ./money rounds values: it was not supplied.'],
    requestedFiles: [],
  },
  findings: [CROSS_FILE, LOCAL],
  metadata: {
    fileName: 'src/pricing.ts',
    language: 'typescript',
    scope: 'with_context',
    repository: null,
    focus: 'general',
    changes: [],
    context: SUMMARY,
    analysisComplete: true,
    discardedFindings: 0,
    limitations: ['Context-aware review: the change was analyzed together with 1 supplied file.'],
    provider: 'fake',
    model: 'fake-model',
    promptVersion: 'review-context-v1',
    durationMs: 1000,
  },
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const urlOf = (input: RequestInfo | URL) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

function mockApi(overrides: { prepare?: () => Promise<Response> } = {}) {
  const fetchMock = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
    const url = urlOf(input);
    if (url.endsWith('/api/health')) {
      return Promise.resolve(
        json({
          status: 'ok',
          service: 'api',
          uptimeSeconds: 1,
          timestamp: '2026-01-01T00:00:00.000Z',
        }),
      );
    }
    if (url.endsWith('/api/compare')) return Promise.resolve(json(DIFF));
    if (url.endsWith('/api/context/prepare')) {
      return overrides.prepare ? overrides.prepare() : Promise.resolve(json(SUMMARY));
    }
    if (url.endsWith('/api/review')) return Promise.resolve(json(RESULT));
    return Promise.reject(new Error(`Unexpected request to ${url}`));
  });
  vi.stubGlobal('fetch', fetchMock);
  const bodiesFor = (path: string) =>
    fetchMock.mock.calls
      .filter(([input]) => urlOf(input).endsWith(path))
      .map(([, init]) =>
        typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
      );
  return { fetchMock, bodiesFor };
}

const setup = () => userEvent.setup({ applyAccept: false });

async function compare(user: ReturnType<typeof setup>) {
  await user.click(screen.getByLabelText('Original (version A)'));
  await user.paste(ORIGINAL);
  await user.click(screen.getByLabelText('Modified (version B)'));
  await user.paste(MODIFIED);
  await user.type(screen.getByLabelText(/File name/), 'src/pricing.ts');
  await user.click(screen.getByRole('button', { name: 'Compare' }));
  await screen.findByRole('region', { name: 'Comparison result' });
}

const contextRegion = () => screen.getByRole('region', { name: /Related files/ });
const reviewRegion = () => screen.getByRole('region', { name: 'AI review' });
const fileOf = (name: string, content: string | Uint8Array<ArrayBuffer>) =>
  new File([content], name, { type: 'text/plain' });

async function upload(user: ReturnType<typeof setup>, files: File[]) {
  await user.upload(screen.getByLabelText('Choose related files'), files);
}

describe('related files (context) workflow', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('adds picked files with their language and size, and rejects unsafe ones with reasons', async () => {
    mockApi();
    const user = setup();
    render(<App />);

    await upload(user, [
      fileOf('cart.ts', CART),
      fileOf('logo.png', 'not really an image'),
      fileOf('blob.ts', new Uint8Array([71, 73, 70, 0, 1, 2])),
      fileOf('latin1.py', new Uint8Array([0x63, 0x61, 0x66, 0xe9])),
    ]);

    const list = await within(contextRegion()).findByRole('list', { name: 'Related files' });
    expect(within(list).getByDisplayValue('cart.ts')).toBeInTheDocument();
    expect(within(list).getByText('typescript')).toBeInTheDocument();
    expect(within(list).getByText(/2 lines · 96 chars/)).toBeInTheDocument();

    const alert = within(contextRegion()).getByRole('alert');
    expect(alert).toHaveTextContent('logo.png: Unsupported file type ".png"');
    expect(alert).toHaveTextContent('blob.ts: Binary file');
    expect(alert).toHaveTextContent('latin1.py: Not valid UTF-8 text');
    expect(within(contextRegion()).getByText(/1 \/ 20 files/)).toBeInTheDocument();
  });

  it('adds a pasted file and removes files', async () => {
    mockApi();
    const user = setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: 'Paste a file' }));
    await user.type(screen.getByLabelText('File path'), 'src/cart.ts');
    await user.click(screen.getByLabelText('File content'));
    await user.paste(CART);
    await user.click(screen.getByRole('button', { name: 'Add pasted file' }));

    expect(screen.getByDisplayValue('src/cart.ts')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove src/cart.ts' }));
    expect(screen.queryByDisplayValue('src/cart.ts')).not.toBeInTheDocument();
  });

  it('flags invalid and duplicate paths, and blocks review until they are fixed', async () => {
    mockApi();
    const user = setup();
    render(<App />);
    await compare(user);
    await upload(user, [fileOf('cart.ts', CART), fileOf('cart.ts', 'export const x = 1;\n')]);

    expect(await screen.findByText('Another related file has the same path')).toBeInTheDocument();
    expect(within(reviewRegion()).getByRole('button', { name: 'Review with AI' })).toBeDisabled();

    const second = screen.getByLabelText('Path of related file 2');
    await user.clear(second);
    await user.type(second, '../secret.ts');
    expect(screen.getByText('Path must not contain "." or ".." segments')).toBeInTheDocument();

    await user.clear(second);
    await user.type(second, 'src/pricing.ts');
    expect(screen.getByText(/This is the changed file itself/)).toBeInTheDocument();

    await user.clear(second);
    await user.type(second, 'src/other.ts');
    expect(within(reviewRegion()).getByRole('button', { name: 'Review with AI' })).toBeEnabled();
  });

  it('checks context without AI and shows what would be sent', async () => {
    const api = mockApi();
    const user = setup();
    render(<App />);
    await upload(user, [fileOf('cart.ts', CART)]);

    expect(screen.getByRole('button', { name: 'Check context' })).toBeDisabled();
    expect(screen.getByText('Compare the two versions first.')).toBeInTheDocument();

    await compare(user);
    const pathInput = screen.getByLabelText('Path of related file 1');
    await user.clear(pathInput);
    await user.type(pathInput, 'src/cart.ts');
    await user.click(screen.getByRole('button', { name: 'Check context' }));

    const result = await screen.findByLabelText('Context check result');
    expect(result).toHaveTextContent('1 of 1 files would be sent');
    expect(result).toHaveTextContent('Changed declarations: calculateDiscount (modified)');
    expect(result).toHaveTextContent('Imported by the changed file but not supplied: ./money');
    expect(screen.getByText(/Sent in full/).closest('p')).toHaveTextContent(
      'Uses the changed `calculateDiscount` (line 2).',
    );
    expect(api.bodiesFor('/api/context/prepare')).toEqual([
      {
        original: ORIGINAL,
        modified: MODIFIED,
        fileName: 'src/pricing.ts',
        context: [{ path: 'src/cart.ts', content: CART }],
      },
    ]);
    expect(api.bodiesFor('/api/review')).toHaveLength(0);

    // Editing the files makes the result stale, so it is hidden.
    await user.type(pathInput, 'x');
    expect(screen.queryByLabelText('Context check result')).not.toBeInTheDocument();
  });

  it('shows context check errors', async () => {
    mockApi({
      prepare: () =>
        Promise.resolve(
          json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid request. bad' } }, 400),
        ),
    });
    const user = setup();
    render(<App />);
    await compare(user);
    await upload(user, [fileOf('cart.ts', CART)]);
    await user.click(screen.getByRole('button', { name: 'Check context' }));
    expect(
      await screen.findByText('Context check failed: Invalid request. bad'),
    ).toBeInTheDocument();
  });

  it('sends related files with the review and renders cross-file findings', async () => {
    const api = mockApi();
    const user = setup();
    render(<App />);
    await compare(user);
    await upload(user, [fileOf('cart.ts', CART)]);

    expect(
      within(reviewRegion()).getByText(/and up to 1 related file to the configured AI/),
    ).toBeInTheDocument();
    await user.click(within(reviewRegion()).getByRole('button', { name: 'Review with AI' }));

    expect(await within(reviewRegion()).findByText('2 findings')).toBeInTheDocument();
    expect(api.bodiesFor('/api/review')).toEqual([
      {
        original: ORIGINAL,
        modified: MODIFIED,
        fileName: 'src/pricing.ts',
        context: [{ path: 'cart.ts', content: CART }],
      },
    ]);

    const region = reviewRegion();
    expect(within(region).getByText('Reviewed with 1 related file')).toBeInTheDocument();
    expect(within(region).getByText('What the AI could not determine')).toBeInTheDocument();
    expect(within(region).getByText(/How \.\/money rounds values/)).toBeInTheDocument();

    // F1 is expanded by default and shows the related caller.
    const f1 = within(region).getByRole('article', { name: /Cart total uses the discount/ });
    expect(within(f1).getByText('Cross-file')).toBeInTheDocument();
    expect(within(f1).getByText('Related code')).toBeInTheDocument();
    expect(within(f1).getByText('src/cart.ts · line 2')).toBeInTheDocument();
    expect(within(f1).getByText('Treats the result as the discounted price')).toBeInTheDocument();
    expect(
      within(f1).getByText('export const total = calculateDiscount(100, 20);'),
    ).toBeInTheDocument();

    // Origin filter.
    await user.click(within(region).getByRole('button', { name: 'Cross-file 1' }));
    expect(within(region).queryByRole('article', { name: /Cart total/ })).not.toBeInTheDocument();
    expect(within(region).getByRole('article', { name: /Local-only finding/ })).toBeInTheDocument();
  });

  it('keeps every file when files are added again before the first batch finishes reading', async () => {
    mockApi();
    render(<App />);
    const input = screen.getByLabelText('Choose related files');
    // Two change events back to back: the second starts before the first has been read.
    fireEvent.change(input, { target: { files: [fileOf('a.ts', 'export const a = 1;\n')] } });
    fireEvent.change(input, { target: { files: [fileOf('b.ts', 'export const b = 2;\n')] } });

    expect(await screen.findByDisplayValue('a.ts')).toBeInTheDocument();
    expect(await screen.findByDisplayValue('b.ts')).toBeInTheDocument();
    expect(screen.getByText(/2 \/ 20 files/)).toBeInTheDocument();
  });

  it('hides the context check result once the code is edited without comparing again', async () => {
    mockApi();
    const user = setup();
    render(<App />);
    await compare(user);
    await upload(user, [fileOf('cart.ts', CART)]);
    await user.click(screen.getByRole('button', { name: 'Check context' }));
    expect(await screen.findByLabelText('Context check result')).toBeInTheDocument();

    await user.click(screen.getByLabelText('Modified (version B)'));
    await user.keyboard('// edit');
    expect(screen.queryByLabelText('Context check result')).not.toBeInTheDocument();
    expect(
      screen.getByText('Compare again: the code changed since the last comparison.'),
    ).toBeInTheDocument();
  });

  it('says when related files changed after a review', async () => {
    mockApi();
    const user = setup();
    render(<App />);
    await compare(user);
    await upload(user, [fileOf('cart.ts', CART)]);
    await user.click(within(reviewRegion()).getByRole('button', { name: 'Review with AI' }));
    await within(reviewRegion()).findByText('2 findings');

    await user.click(screen.getByRole('button', { name: 'Remove cart.ts' }));
    expect(
      within(reviewRegion()).getByText(/The related files changed since this review/),
    ).toBeInTheDocument();
  });
});

describe('secret detection in related files (manual mode)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Fake credentials, assembled at runtime so no literal token exists in the repository.
  const PRIVATE_KEY = [
    '-----BEGIN ',
    'RSA PRIVATE',
    ' KEY-----\nabc\n-----END RSA PRIVATE KEY-----',
  ].join('');
  const POSSIBLE = 'export const config = {\n  password: "hunter2hunter2",\n};\n';

  it('blocks a file with a private key, with no override, and sends nothing', async () => {
    const api = mockApi();
    const user = setup();
    render(<App />);
    await compare(user);
    await upload(user, [fileOf('keys.ts', `export const key = \`${PRIVATE_KEY}\`;\n`)]);

    expect(
      within(contextRegion()).getByText(/^Blocked: contains a private key \(line 1\)/),
    ).toBeInTheDocument();
    expect(within(contextRegion()).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(within(contextRegion()).getByText(/cannot find every secret/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check context' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Remove keys.ts' }));
    expect(screen.queryByText(/Blocked: contains/)).not.toBeInTheDocument();
    expect(api.bodiesFor('/api/context/prepare')).toHaveLength(0);
    expect(api.bodiesFor('/api/review')).toHaveLength(0);
  });

  it('requires an explicit override for a possible secret, and sends the acknowledgement', async () => {
    const api = mockApi();
    const user = setup();
    render(<App />);
    await compare(user);
    await upload(user, [fileOf('config.ts', POSSIBLE)]);

    expect(
      within(contextRegion()).getByText(/^Possible secret: a hard-coded password/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check context' })).toBeDisabled();

    await user.click(screen.getByRole('checkbox', { name: /line 2: this is not a real secret/ }));
    expect(screen.queryByText(/^Possible secret:/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Check context' }));
    await screen.findByLabelText('Context check result');

    expect(api.bodiesFor('/api/context/prepare')).toEqual([
      expect.objectContaining({
        context: [{ path: 'config.ts', content: POSSIBLE, acknowledgeSecretWarning: true }],
      }),
    ]);
    // File contents are never modified.
    expect(JSON.stringify(api.bodiesFor('/api/context/prepare'))).toContain('hunter2hunter2');
  });

  it('applies the same check to pasted files', async () => {
    mockApi();
    const user = setup();
    render(<App />);
    await user.click(screen.getByRole('button', { name: 'Paste a file' }));
    await user.type(screen.getByLabelText('File path'), 'src/aws.ts');
    await user.click(screen.getByLabelText('File content'));
    await user.paste(`const id = "${['AKIA', 'Z3Q5W7Y9B2D4F6H8'].join('')}";`);
    await user.click(screen.getByRole('button', { name: 'Add pasted file' }));
    expect(
      within(contextRegion()).getByText(/^Blocked: contains an AWS access key ID/),
    ).toBeInTheDocument();
  });
});
