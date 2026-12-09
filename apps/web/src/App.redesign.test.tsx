import type { DiffResult, ReviewFinding, ReviewResult } from '@ai-code-reviewer/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

const ORIGINAL = 'l1\nl2\nl3\nconst a = 1;\nreturn a + b;\nend\n';
const MODIFIED = 'l1\nl2\nl3\nconst a = 1;\nreturn a - b;\nend\n';
const CART = "import { sum } from './math';\nexport const total = sum(1, 2);\n";

const DIFF: DiffResult = {
  fileName: 'src/math.ts',
  language: 'typescript',
  hasChanges: true,
  minimal: true,
  contextLines: 3,
  original: { lineCount: 6, lineEnding: 'lf', endsWithNewline: true },
  modified: { lineCount: 6, lineEnding: 'lf', endsWithNewline: true },
  stats: { additions: 1, deletions: 1, hunks: 1 },
  hunks: [
    {
      oldStart: 4,
      oldLines: 3,
      newStart: 4,
      newLines: 3,
      lines: [
        { type: 'context', content: 'const a = 1;', oldLineNumber: 4, newLineNumber: 4 },
        {
          type: 'removed',
          content: 'return a + b;',
          oldLineNumber: 5,
          newLineNumber: null,
          changes: [{ start: 9, end: 10 }],
        },
        {
          type: 'added',
          content: 'return a - b;',
          oldLineNumber: null,
          newLineNumber: 5,
          changes: [{ start: 9, end: 10 }],
        },
        { type: 'context', content: 'end', oldLineNumber: 6, newLineNumber: 6 },
      ],
    },
  ],
};

const finding = (overrides: Partial<ReviewFinding>): ReviewFinding => ({
  id: 'F1',
  title: 'Sum became a difference',
  severity: 'high',
  category: 'logic',
  summary: 'Totals are wrong.',
  explanation: 'The operator changed from + to -.',
  whyIncorrect: 'Callers expect a sum.',
  trigger: 'Any call.',
  impact: 'Wrong totals.',
  fileName: 'src/math.ts',
  location: { precision: 'exact', side: 'modified', startLine: 5, endLine: 5 },
  evidence: 'return a - b;',
  evidenceVerified: true,
  remediation: 'Use +.',
  confidence: 'high',
  origin: 'cross_file',
  related: [
    {
      fileName: 'src/cart.ts',
      location: { precision: 'exact', side: 'context', startLine: 2, endLine: 2 },
      relationship: 'Uses the result as a total',
      evidence: 'export const total = sum(1, 2);',
      evidenceVerified: true,
    },
  ],
  ...overrides,
});

const RESULT: ReviewResult = {
  status: 'completed',
  summary: {
    overallAssessment: 'The change breaks totals.',
    majorRisk: null,
    totalFindings: 2,
    bySeverity: { critical: 0, high: 1, medium: 0, low: 1, info: 0 },
    missingContext: [],
    requestedFiles: [],
  },
  findings: [
    finding({}),
    finding({
      id: 'F2',
      title: 'Minor naming issue',
      severity: 'low',
      origin: 'changed_file',
      related: [],
      location: { precision: 'exact', side: 'modified', startLine: 4, endLine: 4 },
    }),
  ],
  metadata: {
    fileName: 'src/math.ts',
    language: 'typescript',
    scope: 'with_context',
    repository: null,
    focus: 'general',
    changes: [],
    context: null,
    analysisComplete: true,
    discardedFindings: 0,
    limitations: ['Context-aware review.'],
    provider: 'gemini',
    model: 'gemini-test',
    promptVersion: 'review-context-v1',
    durationMs: 1200,
  },
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const urlOf = (input: RequestInfo | URL) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

function mockApi({ ai = { provider: 'gemini', model: 'gemini-test', configured: true } } = {}) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.endsWith('/api/health')) {
        return Promise.resolve(
          json({
            status: 'ok',
            service: 'api',
            uptimeSeconds: 1,
            timestamp: '2026-01-01T00:00:00.000Z',
            ai,
          }),
        );
      }
      if (url.endsWith('/api/compare')) return Promise.resolve(json(DIFF));
      if (url.endsWith('/api/review')) return Promise.resolve(json(RESULT));
      return Promise.reject(new Error(`Unexpected request to ${url}`));
    }),
  );
}

async function compareAndReview(user: ReturnType<typeof userEvent.setup>, { review = true } = {}) {
  await user.click(screen.getByLabelText('Original (version A)'));
  await user.paste(ORIGINAL);
  await user.click(screen.getByLabelText('Modified (version B)'));
  await user.paste(MODIFIED);
  await user.type(screen.getByLabelText(/File name/), 'src/math.ts');
  await user.click(screen.getByRole('button', { name: 'Paste a file' }));
  await user.type(screen.getByLabelText('File path'), 'src/cart.ts');
  await user.click(screen.getByLabelText('File content'));
  await user.paste(CART);
  await user.click(screen.getByRole('button', { name: 'Add pasted file' }));
  const form = screen.getByRole('form', { name: 'Compare code versions' });
  await user.click(within(form).getByRole('button', { name: 'Compare' }));
  await screen.findByRole('region', { name: 'Comparison result' });
  if (review) {
    const panel = screen.getByRole('region', { name: 'AI review' });
    await user.click(within(panel).getByRole('button', { name: 'Review with AI' }));
    await within(panel).findByText('2 findings');
  }
}

const diffRegion = () => screen.getByRole('region', { name: 'Comparison result' });
const row = (key: string) => diffRegion().querySelector(`[data-line="${key}"]`);

describe('redesigned workspace', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    document.documentElement.dataset.theme = 'dark';
  });

  it('starts dark, switches theme, and remembers the choice', async () => {
    mockApi();
    const user = userEvent.setup();
    render(<App />);
    expect(document.documentElement.dataset.theme).toBe('dark');

    await user.click(screen.getByRole('button', { name: 'Switch to light theme' }));

    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('acr-theme')).toBe('light');
    expect(screen.getByRole('button', { name: 'Switch to dark theme' })).toBeInTheDocument();
  });

  it('shows the provider and model the server reports', async () => {
    mockApi();
    render(<App />);
    expect(await screen.findByText('gemini-test')).toBeInTheDocument();
    expect(screen.getByText('Gemini')).toBeInTheDocument();
  });

  it('says when the provider has no API key configured', async () => {
    mockApi({ ai: { provider: 'anthropic', model: 'claude-opus-5-5', configured: false } });
    render(<App />);
    expect(await screen.findByText('not configured')).toBeInTheDocument();
  });

  it('loads the example and starts both editors at the same scroll position', async () => {
    mockApi();
    const user = userEvent.setup();
    render(<App />);
    const original = screen.getByLabelText('Original (version A)');
    const modified = screen.getByLabelText('Modified (version B)');
    original.scrollTop = 120;

    await user.click(screen.getAllByRole('button', { name: 'Try an example' })[0] as HTMLElement);

    expect((original as HTMLTextAreaElement).value).toContain('calculateDiscount');
    expect((modified as HTMLTextAreaElement).value).toContain('calculateDiscount');
    expect(original.scrollTop).toBe(0);
    expect(modified.scrollTop).toBe(0);
    expect(screen.getByDisplayValue('src/pricing.ts')).toBeInTheDocument();
    expect(screen.getByText(/4 \/ 20 files/)).toBeInTheDocument();
    expect(await screen.findByText(/Example loaded/)).toBeInTheDocument();
  });

  it('shows word-level changes, split view, and expandable unchanged lines', async () => {
    mockApi();
    const user = userEvent.setup();
    render(<App />);
    await compareAndReview(user, { review: false });

    expect(
      [...diffRegion().querySelectorAll('.word-removed, .word-added')].map((e) => e.textContent),
    ).toEqual(['+', '-']);

    expect(row('new-1')).toBeNull();
    await user.click(within(diffRegion()).getByRole('button', { name: /Show 3 unchanged lines/ }));
    expect(row('new-1')?.textContent).toContain('l1');

    await user.click(within(diffRegion()).getByRole('button', { name: /Split/ }));
    expect(diffRegion().querySelector('[data-layout="split"]')).not.toBeNull();
    expect(row('new-5')?.textContent).toContain('return a + b;');
    expect(row('new-5')?.textContent).toContain('return a - b;');
  });

  it('jumps from a finding to its line, and from a gutter marker to its finding', async () => {
    mockApi();
    const user = userEvent.setup();
    render(<App />);
    await compareAndReview(user);

    await user.click(screen.getByRole('button', { name: 'Jump to the code for F1' }));
    expect(row('new-5')).toHaveAttribute('data-highlight');

    await user.click(within(diffRegion()).getByRole('button', { name: 'Show finding F2' }));
    const f2 = screen.getByRole('article', { name: /Minor naming issue/ });
    expect(f2).toHaveAttribute('data-active', 'true');
    expect(within(f2).getByRole('button', { name: /Minor naming issue/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('opens related code from another file in a preview, closed with Escape', async () => {
    mockApi();
    const user = userEvent.setup();
    render(<App />);
    await compareAndReview(user);

    await user.click(screen.getByRole('button', { name: 'src/cart.ts · line 2' }));
    const dialog = screen.getByRole('dialog', { name: 'Preview of src/cart.ts' });
    expect(dialog).toHaveTextContent('export const total = sum(1, 2);');
    expect(dialog.querySelector('[data-highlight="true"]')?.textContent).toContain('total');
    expect(screen.getByRole('button', { name: 'Close preview' })).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('copies a finding as Markdown', async () => {
    mockApi();
    const writeText = vi.fn(() => Promise.resolve());
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<App />);
    await compareAndReview(user);

    await user.click(screen.getByRole('button', { name: 'Copy as Markdown' }));

    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining('### F1 · High: Sum became a difference'),
    );
    expect(await screen.findByText('F1 copied as Markdown')).toBeInTheDocument();
  });

  it('moves between findings with j and k, but not while typing', async () => {
    mockApi();
    const user = userEvent.setup();
    render(<App />);
    await compareAndReview(user);

    fireEvent.keyDown(window, { key: 'j' });
    expect(screen.getByRole('article', { name: /Sum became/ })).toHaveAttribute(
      'data-active',
      'true',
    );
    fireEvent.keyDown(window, { key: 'j' });
    expect(screen.getByRole('article', { name: /Minor naming/ })).toHaveAttribute(
      'data-active',
      'true',
    );
    fireEvent.keyDown(window, { key: 'k' });
    expect(screen.getByRole('article', { name: /Sum became/ })).toHaveAttribute(
      'data-active',
      'true',
    );

    fireEvent.keyDown(screen.getByLabelText('Modified (version B)'), { key: 'j' });
    expect(screen.getByRole('article', { name: /Sum became/ })).toHaveAttribute(
      'data-active',
      'true',
    );
  });

  it('on narrow screens, keeps the next action in a bottom bar', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query.includes('max-width'),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      })),
    );
    mockApi();
    const user = userEvent.setup();
    render(<App />);
    const bar = () => screen.getByRole('region', { name: 'Next step' });
    expect(within(bar()).getByRole('button', { name: 'Compare' })).toBeDisabled();

    await compareAndReview(user, { review: false });
    expect(within(bar()).getByRole('button', { name: 'Review with AI' })).toBeEnabled();
    // Mobile: the diff is unified only.
    expect(within(diffRegion()).queryByRole('group', { name: 'Diff layout' })).toBeNull();
  });
});
