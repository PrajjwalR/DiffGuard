import type {
  DiffResult,
  InvestigationResult,
  ReviewFinding,
  ReviewResult,
} from '@ai-code-reviewer/shared';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

const ORIGINAL = 'function total(items) {\n  return items.reduce((s, i) => s + i.price, 0);\n}\n';
const MODIFIED = 'function total(items) {\n  return items.reduce((s, i) => s + i.price);\n}\n';

const DIFF: DiffResult = {
  fileName: 'total.js',
  language: 'javascript',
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
          content: '  return items.reduce((s, i) => s + i.price, 0);',
          oldLineNumber: 2,
          newLineNumber: null,
        },
        {
          type: 'added',
          content: '  return items.reduce((s, i) => s + i.price);',
          oldLineNumber: null,
          newLineNumber: 2,
        },
      ],
    },
  ],
};

const FINDING: ReviewFinding = {
  id: 'F1',
  title: 'reduce without initial value throws on empty arrays',
  severity: 'high',
  category: 'edge_case',
  summary: 'Empty carts now crash.',
  explanation: 'The initial value 0 was removed.',
  whyIncorrect: 'reduce on [] without an initial value throws.',
  trigger: 'total([])',
  impact: 'Checkout crashes for empty carts.',
  fileName: 'total.js',
  location: { precision: 'exact', side: 'modified', startLine: 2, endLine: 2 },
  evidence: 'return items.reduce((s, i) => s + i.price);',
  evidenceVerified: true,
  remediation: 'Restore the initial value 0.',
  confidence: 'high',
  origin: 'changed_file',
  related: [],
};

const REVIEW: ReviewResult = {
  status: 'completed',
  summary: {
    overallAssessment: 'Removes the reduce initial value.',
    majorRisk: 'Empty carts crash checkout.',
    totalFindings: 1,
    bySeverity: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
    missingContext: [],
    requestedFiles: [],
  },
  findings: [FINDING],
  metadata: {
    fileName: 'total.js',
    language: 'javascript',
    scope: 'diff_only',
    context: null,
    repository: null,
    focus: 'general',
    changes: [],
    analysisComplete: true,
    discardedFindings: 0,
    limitations: ['Diff-focused review.'],
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    promptVersion: 'review-v1',
    durationMs: 4200,
  },
};

const investigation = (overrides: Partial<InvestigationResult> = {}): InvestigationResult => ({
  findingId: 'F1',
  verdict: 'confirmed',
  summary: 'reduce is called without an initial value on line 2.',
  evidence: [
    {
      fileName: 'total.js',
      location: { precision: 'exact', side: 'modified', startLine: 2, endLine: 2 },
      quote: 'return items.reduce((s, i) => s + i.price);',
      evidenceVerified: true,
      supports: 'finding',
      explanation: 'No initial value is passed.',
    },
    {
      fileName: 'total.js',
      location: { precision: 'exact', side: 'original', startLine: 2, endLine: 2 },
      quote: 'return items.reduce((s, i) => s + i.price, 0);',
      evidenceVerified: true,
      supports: 'finding',
      explanation: 'Version A passed 0.',
    },
  ],
  reasoning: [
    { claim: 'Line 2 calls reduce without an initial value.', basis: 'shown', evidence: 0 },
    { claim: 'Version A passed 0.', basis: 'shown', evidence: 1 },
  ],
  missingContext: [],
  requestedFiles: [],
  metadata: {
    modelVerdict: 'confirmed',
    discardedEvidence: 0,
    limitations: ['An AI re-checked this one finding.'],
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    promptVersion: 'investigate-v1',
    durationMs: 3100,
  },
  ...overrides,
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const urlOf = (input: RequestInfo | URL) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

function mockApi(investigate: (call: number, signal?: AbortSignal | null) => Promise<Response>) {
  let investigations = 0;
  let reviews = 0;
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    if (url.endsWith('/api/health')) {
      return Promise.resolve(
        json({ status: 'ok', service: 'api', uptimeSeconds: 1, timestamp: '2026-01-01T00:00:00Z' }),
      );
    }
    if (url.endsWith('/api/compare')) return Promise.resolve(json(DIFF));
    if (url.endsWith('/api/review')) {
      reviews++;
      return Promise.resolve(json(REVIEW));
    }
    if (url.endsWith('/api/investigate')) return investigate(++investigations, init?.signal);
    return Promise.reject(new Error(`Unexpected request to ${url}`));
  });
  vi.stubGlobal('fetch', fetchMock);
  const bodies = (path: string) =>
    fetchMock.mock.calls
      .filter(([input]) => urlOf(input).endsWith(path))
      .map(([, init]) =>
        typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
      );
  return { bodies, reviewCount: () => reviews };
}

const reviewRegion = () => screen.getByRole('region', { name: 'AI review' });
const card = () => screen.getByRole('article', { name: /reduce without initial value/ });

async function reviewed(user: ReturnType<typeof userEvent.setup>) {
  render(<App />);
  await user.click(screen.getByLabelText('Original (version A)'));
  await user.paste(ORIGINAL);
  await user.click(screen.getByLabelText('Modified (version B)'));
  await user.paste(MODIFIED);
  await user.type(screen.getByLabelText(/File name/), 'total.js');
  await user.click(screen.getByRole('button', { name: 'Compare' }));
  await screen.findByRole('region', { name: 'Comparison result' });
  await user.click(within(reviewRegion()).getByRole('button', { name: 'Review with AI' }));
  await within(reviewRegion()).findByText('1 finding');
}

describe('investigating a finding (Phase 5)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('investigates only on click, with the review request, and shows the verdict and evidence', async () => {
    const api = mockApi(() => Promise.resolve(json(investigation())));
    const user = userEvent.setup();
    await reviewed(user);

    const panel = within(card()).getByRole('region', { name: 'Investigation' });
    expect(panel).toHaveTextContent('One focused AI check of this finding');
    expect(api.bodies('/api/investigate')).toHaveLength(0);

    await user.click(within(panel).getByRole('button', { name: 'Investigate' }));
    expect(await within(panel).findByText('Confirmed')).toBeInTheDocument();
    expect(api.bodies('/api/investigate')).toEqual([
      {
        review: { original: ORIGINAL, modified: MODIFIED, fileName: 'total.js' },
        finding: FINDING,
      },
    ]);
    // The verdict also shows in the finding header.
    expect(within(card()).getAllByText('Confirmed')).toHaveLength(2);
    expect(panel).toHaveTextContent('reduce is called without an initial value on line 2.');
    const evidence = within(panel).getByRole('list', { name: 'Investigation evidence' });
    expect(within(evidence).getAllByText('Supports the finding')).toHaveLength(2);
    const jumps = within(evidence).getAllByRole('button', { name: /total\.js/ });
    expect(jumps).toHaveLength(2);
    jumps.forEach((jump) => {
      expect(jump).toBeEnabled();
    });
    expect(api.reviewCount()).toBe(1);
  });

  it('marks a refuted finding without hiding it, and warns about unverified quotes', async () => {
    mockApi(() =>
      Promise.resolve(
        json(
          investigation({
            verdict: 'refuted',
            summary: 'Callers never pass an empty list.',
            evidence: [
              {
                fileName: 'total.js',
                location: { precision: 'unavailable', side: 'modified' },
                quote: 'if (items.length === 0) return 0;',
                evidenceVerified: false,
                supports: 'against',
                explanation: 'A guard returns early.',
              },
            ],
          }),
        ),
      ),
    );
    const user = userEvent.setup();
    await reviewed(user);
    await user.click(within(card()).getByRole('button', { name: 'Investigate' }));
    await within(card()).findAllByText('Refuted');
    expect(card()).toHaveAttribute('data-verdict', 'refuted');
    expect(within(card()).getByText('Against the finding')).toBeInTheDocument();
    expect(
      within(card()).getByText(/could not be matched at the cited lines of the code/),
    ).toBeInTheDocument();
    expect(screen.getByText('1 finding')).toBeInTheDocument();
  });

  it('shows when a verdict rests on an assumption and was overridden (Phase 8.1 regression)', async () => {
    mockApi(() =>
      Promise.resolve(
        json(
          investigation({
            verdict: 'inconclusive',
            reasoning: [
              {
                claim: 'Line 2 calls reduce without an initial value.',
                basis: 'shown',
                evidence: 0,
              },
              { claim: 'total is called with an empty list.', basis: 'assumed', evidence: null },
            ],
            metadata: { ...investigation().metadata, modelVerdict: 'confirmed' },
          }),
        ),
      ),
    );
    const user = userEvent.setup();
    await reviewed(user);
    await user.click(within(card()).getByRole('button', { name: 'Investigate' }));
    const panel = within(card()).getByRole('region', { name: 'Investigation' });
    expect(await within(panel).findByText(/The AI leaned towards/)).toHaveTextContent(
      'The AI leaned towards Confirmed, but that verdict needs code that was not shown',
    );
    const steps = within(panel).getByRole('list', { name: 'Reasoning steps' });
    expect(
      within(steps)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'ShownLine 2 calls reduce without an initial value. (quote 1)',
      'Assumedtotal is called with an empty list.',
    ]);
    // The finding header shows the verdict that stands, not the model's.
    expect(within(card()).getAllByText('Inconclusive').length).toBeGreaterThan(0);
    const header = within(card()).getByRole('button', { expanded: true });
    expect(within(header).getByText('Inconclusive')).toBeInTheDocument();
    expect(within(header).queryByText('Confirmed')).toBeNull();
  });

  it('can be cancelled, and retried after a failure', async () => {
    const api = mockApi((call, signal) => {
      if (call === 1) {
        return new Promise((_, reject) => {
          signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }
      if (call === 2) {
        return Promise.resolve(
          json(
            {
              error: {
                code: 'RATE_LIMITED',
                message: 'The AI provider is rate limiting requests.',
                retryable: true,
              },
            },
            429,
          ),
        );
      }
      return Promise.resolve(json(investigation({ verdict: 'inconclusive', evidence: [] })));
    });
    const user = userEvent.setup();
    await reviewed(user);
    const panel = () => within(card()).getByRole('region', { name: 'Investigation' });

    await user.click(within(panel()).getByRole('button', { name: 'Investigate' }));
    expect(within(panel()).getByRole('status')).toHaveTextContent(/Investigating/);
    await user.click(within(panel()).getByRole('button', { name: 'Cancel' }));
    expect(within(panel()).getByRole('button', { name: 'Investigate' })).toBeInTheDocument();

    await user.click(within(panel()).getByRole('button', { name: 'Investigate' }));
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('rate limiting');
    await user.click(within(panel()).getByRole('button', { name: 'Try again' }));
    expect(await within(panel()).findByText('Inconclusive')).toBeInTheDocument();
    expect(api.bodies('/api/investigate')).toHaveLength(3);
  });

  it('starts fresh after a new review', async () => {
    mockApi(() => Promise.resolve(json(investigation())));
    const user = userEvent.setup();
    await reviewed(user);
    await user.click(within(card()).getByRole('button', { name: 'Investigate' }));
    await within(card()).findAllByText('Confirmed');
    await user.click(within(reviewRegion()).getByRole('button', { name: 'Review again' }));
    await within(reviewRegion()).findByText('1 finding');
    expect(within(card()).queryByText('Confirmed')).not.toBeInTheDocument();
    expect(within(card()).getByRole('button', { name: 'Investigate' })).toBeInTheDocument();
  });

  it('includes the verdict when a finding is copied as Markdown', async () => {
    mockApi(() => Promise.resolve(json(investigation())));
    const writeText = vi.fn(() => Promise.resolve());
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await reviewed(user);
    await user.click(within(card()).getByRole('button', { name: 'Investigate' }));
    await within(card()).findAllByText('Confirmed');
    await user.click(within(card()).getByRole('button', { name: 'Copy as Markdown' }));
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining(
        '**Investigation: Confirmed.** reduce is called without an initial value',
      ),
    );
  });
});
