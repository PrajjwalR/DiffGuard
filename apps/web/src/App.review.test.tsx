import type { DiffResult, ReviewFinding, ReviewResult } from '@ai-code-reviewer/shared';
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

const finding = (overrides: Partial<ReviewFinding>): ReviewFinding => ({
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
  ...overrides,
});

function reviewResult(findings: ReviewFinding[]): ReviewResult {
  const bySeverity = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const f of findings) bySeverity[f.severity]++;
  return {
    status: 'completed',
    summary: {
      overallAssessment: findings.length
        ? 'Removes the reduce initial value.'
        : 'The change looks correct.',
      majorRisk: findings.length ? 'Empty carts crash checkout.' : null,
      totalFindings: findings.length,
      bySeverity,
      missingContext: [],
      requestedFiles: [],
    },
    findings,
    metadata: {
      fileName: 'total.js',
      language: 'javascript',
      scope: 'diff_only',
      repository: null,
      focus: 'general',
      changes: [],
      context: null,
      analysisComplete: true,
      discardedFindings: 0,
      limitations: [
        'Diff-focused review: only the two submitted versions of this file were analyzed.',
      ],
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      promptVersion: 'review-v1',
      durationMs: 4200,
    },
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const urlOf = (input: RequestInfo | URL) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

/** `review` is called once per review request; returns the mocked fetch. */
function mockApi(review: (call: number) => Promise<Response>) {
  let reviewCalls = 0;
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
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
    if (url.endsWith('/api/review')) {
      if (init?.signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
      reviewCalls++;
      return review(reviewCalls);
    }
    return Promise.reject(new Error(`Unexpected request to ${url}`));
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    fetchMock,
    reviewBodies: () =>
      fetchMock.mock.calls
        .filter(([input]) => urlOf(input).endsWith('/api/review'))
        .map(([, init]) =>
          typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
        ),
  };
}

async function compare(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByLabelText('Original (version A)'));
  await user.paste(ORIGINAL);
  await user.click(screen.getByLabelText('Modified (version B)'));
  await user.paste(MODIFIED);
  await user.type(screen.getByLabelText(/File name/), 'total.js');
  await user.click(screen.getByRole('button', { name: 'Compare' }));
  await screen.findByRole('region', { name: 'Comparison result' });
}

const reviewRegion = () => screen.getByRole('region', { name: 'AI review' });

describe('AI review workflow', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('never calls the review API until the user asks for it', async () => {
    const api = mockApi(() => Promise.resolve(json(reviewResult([]))));
    const user = userEvent.setup();
    render(<App />);
    await compare(user);

    expect(within(reviewRegion()).getByRole('button', { name: 'Review with AI' })).toBeEnabled();
    expect(api.reviewBodies()).toHaveLength(0);
  });

  it('shows a reviewing state, then the summary and findings', async () => {
    let resolveReview: (response: Response) => void = () => undefined;
    const api = mockApi(
      () =>
        new Promise<Response>((resolve) => {
          resolveReview = resolve;
        }),
    );
    const user = userEvent.setup();
    render(<App />);
    await compare(user);

    await user.click(screen.getByRole('button', { name: 'Review with AI' }));

    expect(within(reviewRegion()).getByRole('status')).toHaveTextContent(/Reviewing the change/);
    expect(
      within(reviewRegion()).getByText(/the server retries once automatically/),
    ).toBeInTheDocument();
    expect(api.reviewBodies()).toEqual([
      { original: ORIGINAL, modified: MODIFIED, fileName: 'total.js' },
    ]);

    resolveReview(json(reviewResult([finding({})])));

    expect(await within(reviewRegion()).findByText('1 finding')).toBeInTheDocument();
    expect(within(reviewRegion()).getByText(/Empty carts crash checkout/)).toBeInTheDocument();
    expect(within(reviewRegion()).getByText(/AI-generated assessments/)).toBeInTheDocument();
  });

  it('renders finding details, and expands and collapses them', async () => {
    mockApi(() =>
      Promise.resolve(
        json(
          reviewResult([
            finding({}),
            finding({
              id: 'F2',
              title: 'Second finding',
              severity: 'low',
              confidence: 'low',
              location: { precision: 'unavailable', side: 'modified' },
              evidenceVerified: false,
            }),
          ]),
        ),
      ),
    );
    const user = userEvent.setup();
    render(<App />);
    await compare(user);
    await user.click(screen.getByRole('button', { name: 'Review with AI' }));
    await within(reviewRegion()).findByText('2 findings');

    // First finding starts expanded with every detail section.
    const first = screen.getByRole('button', { name: /reduce without initial value/ });
    expect(first).toHaveAttribute('aria-expanded', 'true');
    for (const text of [
      'The initial value 0 was removed.',
      'reduce on [] without an initial value throws.',
      'total([])',
      'Checkout crashes for empty carts.',
      'Restore the initial value 0.',
    ]) {
      expect(within(reviewRegion()).getByText(text)).toBeInTheDocument();
    }
    expect(
      within(reviewRegion()).getByText('return items.reduce((s, i) => s + i.price);'),
    ).toBeInTheDocument();
    expect(first).toHaveTextContent('High');
    expect(first).toHaveTextContent('Edge case');
    expect(first).toHaveTextContent('total.js · modified line 2');
    expect(first).toHaveTextContent('Strong evidence');

    const second = screen.getByRole('button', { name: /Second finding/ });
    expect(second).toHaveAttribute('aria-expanded', 'false');
    expect(second).toHaveTextContent('exact lines unavailable');
    expect(second).toHaveTextContent('Needs verification');

    await user.click(second);
    expect(second).toHaveAttribute('aria-expanded', 'true');
    expect(
      within(reviewRegion()).getByText(/could not be matched at the cited lines/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(first).toHaveAttribute('aria-expanded', 'false');
    expect(second).toHaveAttribute('aria-expanded', 'false');
  });

  it('filters findings by severity', async () => {
    mockApi(() =>
      Promise.resolve(
        json(
          reviewResult([finding({}), finding({ id: 'F2', title: 'Minor issue', severity: 'low' })]),
        ),
      ),
    );
    const user = userEvent.setup();
    render(<App />);
    await compare(user);
    await user.click(screen.getByRole('button', { name: 'Review with AI' }));
    await within(reviewRegion()).findByText('2 findings');

    await user.click(screen.getByRole('button', { name: 'High 1' }));

    expect(screen.getByRole('button', { name: 'High 1' })).toHaveAttribute('aria-pressed', 'false');
    expect(
      screen.queryByRole('button', { name: /reduce without initial value/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Minor issue/ })).toBeInTheDocument();
  });

  it('shows a clean review without claiming the code is bug-free', async () => {
    mockApi(() => Promise.resolve(json(reviewResult([]))));
    const user = userEvent.setup();
    render(<App />);
    await compare(user);
    await user.click(screen.getByRole('button', { name: 'Review with AI' }));

    expect(
      await within(reviewRegion()).findByText('No issues found in the reviewed change'),
    ).toBeInTheDocument();
    expect(within(reviewRegion()).getByText(/may still contain bugs/)).toBeInTheDocument();
    expect(
      within(reviewRegion()).getByText(/A clean review is not a guarantee/),
    ).toBeInTheDocument();
  });

  it('shows the API error and retries on request', async () => {
    const api = mockApi((call) =>
      Promise.resolve(
        call === 1
          ? json(
              {
                error: {
                  code: 'RATE_LIMITED',
                  message: 'The AI provider is rate limiting requests.',
                  retryable: true,
                },
              },
              429,
            )
          : json(reviewResult([])),
      ),
    );
    const user = userEvent.setup();
    render(<App />);
    await compare(user);
    await user.click(screen.getByRole('button', { name: 'Review with AI' }));

    expect(await within(reviewRegion()).findByRole('alert')).toHaveTextContent(
      'Review failed: The AI provider is rate limiting requests.',
    );

    await user.click(screen.getByRole('button', { name: 'Retry review' }));

    expect(
      await within(reviewRegion()).findByText('No issues found in the reviewed change'),
    ).toBeInTheDocument();
    expect(api.reviewBodies()).toHaveLength(2);
  });

  it('says when the server retried automatically, and only then (ADR-019)', async () => {
    const retried = reviewResult([]);
    retried.metadata.providerCalls = 2;
    retried.metadata.limitations = [
      'The AI provider was briefly unavailable (HTTP 503), so the server retried once automatically; this answer came from the second attempt.',
    ];
    mockApi((call) => Promise.resolve(json(call === 1 ? retried : reviewResult([]))));
    const user = userEvent.setup();
    render(<App />);
    await compare(user);

    await user.click(screen.getByRole('button', { name: 'Review with AI' }));
    expect(await within(reviewRegion()).findByRole('note')).toHaveTextContent(
      'Answered on the second attempt: the server retried once automatically.',
    );
    expect(within(reviewRegion()).getByText(/HTTP 503/)).toBeInTheDocument();

    await user.click(within(reviewRegion()).getByRole('button', { name: /Review again/ }));
    await within(reviewRegion()).findByText('No issues found in the reviewed change');
    expect(within(reviewRegion()).queryByRole('note')).toBeNull();
  });

  it('shows that a failed review was already retried', async () => {
    mockApi(() =>
      Promise.resolve(
        json(
          {
            error: {
              code: 'PROVIDER_UNAVAILABLE',
              message:
                'The AI provider is temporarily unavailable. Try again shortly. The server already retried once automatically.',
              retryable: true,
            },
          },
          503,
        ),
      ),
    );
    const user = userEvent.setup();
    render(<App />);
    await compare(user);
    await user.click(screen.getByRole('button', { name: 'Review with AI' }));
    expect(await within(reviewRegion()).findByRole('alert')).toHaveTextContent(
      'The server already retried once automatically.',
    );
    expect(within(reviewRegion()).getByRole('button', { name: 'Retry review' })).toBeEnabled();
  });

  it('does not offer a retry for non-retryable errors', async () => {
    mockApi(() =>
      Promise.resolve(
        json(
          {
            error: {
              code: 'AI_REVIEW_NOT_CONFIGURED',
              message: 'AI review is not configured on the server.',
              retryable: false,
            },
          },
          503,
        ),
      ),
    );
    const user = userEvent.setup();
    render(<App />);
    await compare(user);
    await user.click(screen.getByRole('button', { name: 'Review with AI' }));

    expect(await within(reviewRegion()).findByRole('alert')).toHaveTextContent(/not configured/);
    expect(screen.queryByRole('button', { name: 'Retry review' })).not.toBeInTheDocument();
  });

  it('can cancel a review in progress', async () => {
    mockApi(() => new Promise<Response>(() => undefined));
    const user = userEvent.setup();
    render(<App />);
    await compare(user);
    await user.click(screen.getByRole('button', { name: 'Review with AI' }));

    await user.click(within(reviewRegion()).getByRole('button', { name: 'Cancel' }));

    expect(within(reviewRegion()).getByRole('button', { name: 'Review with AI' })).toBeEnabled();
  });

  it('blocks reviewing a stale comparison', async () => {
    const api = mockApi(() => Promise.resolve(json(reviewResult([]))));
    const user = userEvent.setup();
    render(<App />);
    await compare(user);

    await user.type(screen.getByLabelText('Modified (version B)'), 'x');

    expect(within(reviewRegion()).getByRole('button', { name: 'Review with AI' })).toBeDisabled();
    expect(within(reviewRegion()).getByText(/Compare again to review/)).toBeInTheDocument();
    expect(api.reviewBodies()).toHaveLength(0);
  });
});

describe('security-focused review (Stage 8.4)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the chosen focus, labels the result, and asks to review again after a change', async () => {
    const secure = reviewResult([finding({ category: 'security', title: 'SQL injection' })]);
    secure.metadata = {
      ...secure.metadata,
      focus: 'security',
      promptVersion: 'review-v2+security-v1',
    };
    const api = mockApi(() => Promise.resolve(json(secure)));
    const user = userEvent.setup();
    render(<App />);
    await compare(user);

    const focus = within(reviewRegion()).getByRole('group', { name: 'Review focus' });
    expect(within(focus).getByRole('button', { name: 'General' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(within(focus).getByRole('button', { name: 'Security' }));
    expect(within(reviewRegion()).getByText(/Only security defects/)).toBeInTheDocument();
    expect(within(reviewRegion()).getByText(/for a security-focused review/)).toBeInTheDocument();
    expect(within(reviewRegion()).getByText('Injection and path traversal')).toBeInTheDocument();
    await user.click(within(reviewRegion()).getByRole('button', { name: 'Review with AI' }));
    await within(reviewRegion()).findByText('1 finding');
    expect(api.reviewBodies()).toEqual([
      { original: ORIGINAL, modified: MODIFIED, fileName: 'total.js', focus: 'security' },
    ]);
    expect(within(reviewRegion()).getByText('Security focus')).toBeInTheDocument();

    await user.click(
      within(within(reviewRegion()).getByRole('group', { name: 'Review focus' })).getByRole(
        'button',
        {
          name: 'General',
        },
      ),
    );
    expect(
      within(reviewRegion()).getByText(
        'The review focus changed since this review. Review again to apply it.',
      ),
    ).toBeInTheDocument();
  });
});
