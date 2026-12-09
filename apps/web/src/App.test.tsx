import type { DiffResult } from '@ai-code-reviewer/shared';
import { COMPARE_LIMITS } from '@ai-code-reviewer/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

const HEALTH = {
  status: 'ok',
  service: 'api',
  uptimeSeconds: 1,
  timestamp: '2026-01-01T00:00:00.000Z',
};

const DIFF: DiffResult = {
  fileName: 'src/math.ts',
  language: 'typescript',
  hasChanges: true,
  minimal: true,
  contextLines: 3,
  original: { lineCount: 2, lineEnding: 'lf', endsWithNewline: true },
  modified: { lineCount: 2, lineEnding: 'lf', endsWithNewline: true },
  stats: { additions: 1, deletions: 1, hunks: 1 },
  hunks: [
    {
      oldStart: 1,
      oldLines: 2,
      newStart: 1,
      newLines: 2,
      lines: [
        { type: 'context', content: 'const a = 1;', oldLineNumber: 1, newLineNumber: 1 },
        { type: 'removed', content: 'return a + b;', oldLineNumber: 2, newLineNumber: null },
        { type: 'added', content: 'return a - b;', oldLineNumber: null, newLineNumber: 2 },
      ],
    },
  ],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const urlOf = (input: RequestInfo | URL) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

function jsonBodyOf(init: RequestInit | undefined): unknown {
  if (typeof init?.body !== 'string') throw new Error('Expected a JSON string request body');
  return JSON.parse(init.body);
}

/** Routes mocked fetch calls by URL; `compare` controls the /api/compare response. */
function mockApi(compare: (init: RequestInit | undefined) => Promise<Response>) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    if (url.endsWith('/api/health')) return Promise.resolve(json(HEALTH));
    if (url.endsWith('/api/compare')) return compare(init);
    return Promise.reject(new Error(`Unexpected request to ${url}`));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const compareCalls = (fetchMock: ReturnType<typeof mockApi>) =>
  fetchMock.mock.calls.filter(([input]) => urlOf(input).endsWith('/api/compare'));

async function fillAndCompare(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByLabelText('Original (version A)'));
  await user.paste('const a = 1;\nreturn a + b;\n');
  await user.click(screen.getByLabelText('Modified (version B)'));
  await user.paste('const a = 1;\nreturn a - b;\n');
  await user.type(screen.getByLabelText(/File name/), 'src/math.ts');
  await user.click(screen.getByRole('button', { name: 'Compare' }));
}

describe('App compare workflow', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('has exactly one level-one heading, named after the product', async () => {
    mockApi(() => Promise.resolve(json(DIFF)));
    render(<App />);
    const [title, ...others] = screen.getAllByRole('heading', { level: 1 });
    expect(others).toHaveLength(0);
    // The short name is for narrow screens and hidden from assistive technology.
    expect(title).toHaveAccessibleName('AI Code Change Reviewer');
    expect(await screen.findByText(/API online/)).toBeInTheDocument();
  });

  it('disables Compare until some code is entered', async () => {
    mockApi(() => Promise.resolve(json(DIFF)));
    render(<App />);
    expect(screen.getByRole('button', { name: 'Compare' })).toBeDisabled();
    expect(await screen.findByText(/API online/)).toBeInTheDocument();
  });

  it('sends the inputs, shows a loading state, then renders the diff', async () => {
    let resolveCompare: (response: Response) => void = () => undefined;
    const fetchMock = mockApi(
      () =>
        new Promise<Response>((resolve) => {
          resolveCompare = resolve;
        }),
    );
    const user = userEvent.setup();
    render(<App />);

    await fillAndCompare(user);

    expect(screen.getByRole('button', { name: 'Comparing…' })).toBeDisabled();
    const [, init] = compareCalls(fetchMock)[0] ?? [];
    expect(jsonBodyOf(init)).toEqual({
      original: 'const a = 1;\nreturn a + b;\n',
      modified: 'const a = 1;\nreturn a - b;\n',
      fileName: 'src/math.ts',
      // The UI asks for word-level changes to highlight them in the diff.
      wordDiff: true,
    });

    resolveCompare(json(DIFF));

    const result = await screen.findByRole('region', { name: 'Comparison result' });
    expect(within(result).getByRole('heading', { name: 'src/math.ts' })).toBeInTheDocument();
    expect(within(result).getByText('+1')).toBeInTheDocument();
    expect(within(result).getByText('−1')).toBeInTheDocument();
    const removed = result.querySelector('[data-line-type="removed"]');
    const added = result.querySelector('[data-line-type="added"]');
    expect(removed?.textContent).toContain('return a + b;');
    expect(added?.textContent).toContain('return a - b;');
    expect(screen.getByRole('button', { name: 'Compare' })).toBeEnabled();
  });

  it('shows a clear message when the versions have no line differences', async () => {
    mockApi(() =>
      Promise.resolve(
        json({
          ...DIFF,
          hasChanges: false,
          stats: { additions: 0, deletions: 0, hunks: 0 },
          hunks: [],
        }),
      ),
    );
    const user = userEvent.setup();
    render(<App />);
    await fillAndCompare(user);

    expect(await screen.findByText(/No line differences/)).toBeInTheDocument();
  });

  it('shows the API error message when the comparison fails', async () => {
    mockApi(() =>
      Promise.resolve(
        json(
          { error: { code: 'VALIDATION_ERROR', message: 'Invalid request. original: too long' } },
          400,
        ),
      ),
    );
    const user = userEvent.setup();
    render(<App />);
    await fillAndCompare(user);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Comparison failed: Invalid request. original: too long',
    );
    expect(screen.queryByRole('region', { name: 'Comparison result' })).not.toBeInTheDocument();
  });

  it('flags the result as stale when inputs change after comparing', async () => {
    mockApi(() => Promise.resolve(json(DIFF)));
    const user = userEvent.setup();
    render(<App />);
    await fillAndCompare(user);
    await screen.findByRole('region', { name: 'Comparison result' });
    expect(screen.queryByText(/inputs have changed/)).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Modified (version B)'), 'x');

    expect(screen.getByText(/inputs have changed/)).toBeInTheDocument();
  });

  it('blocks submission and explains when an input exceeds the limits', () => {
    const fetchMock = mockApi(() => Promise.resolve(json(DIFF)));
    render(<App />);

    fireEvent.change(screen.getByLabelText('Original (version A)'), {
      target: { value: 'x'.repeat(COMPARE_LIMITS.maxCharsPerVersion + 1) },
    });

    expect(screen.getByRole('button', { name: 'Compare' })).toBeDisabled();
    expect(screen.getByText(/Reduce the input/)).toBeInTheDocument();
    expect(compareCalls(fetchMock)).toHaveLength(0);
  });
});
