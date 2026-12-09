import type { DiffResult } from '@ai-code-reviewer/shared';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

/** Stage 8.10 (ADR-054): changed code is checked for secrets before it is sent. */

// Built at runtime so no credential-shaped literal lives in the repository.
const TOKEN = ['gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');
const ORIGINAL = 'const token = process.env.TOKEN;\n';
const WITH_TOKEN = `const token = "${TOKEN}";\n`;
const WITH_POSSIBLE = 'const password = "hunter2hunter2";\n';

const DIFF: DiffResult = {
  fileName: 'auth.js',
  language: 'javascript',
  hasChanges: true,
  minimal: true,
  contextLines: 3,
  original: { lineCount: 1, lineEnding: 'lf', endsWithNewline: true },
  modified: { lineCount: 1, lineEnding: 'lf', endsWithNewline: true },
  stats: { additions: 1, deletions: 1, hunks: 1 },
  hunks: [
    {
      oldStart: 1,
      oldLines: 1,
      newStart: 1,
      newLines: 1,
      lines: [
        { type: 'removed', content: 'old', oldLineNumber: 1, newLineNumber: null },
        { type: 'added', content: 'new', oldLineNumber: null, newLineNumber: 1 },
      ],
    },
  ],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const urlOf = (input: RequestInfo | URL) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

function mockApi() {
  const fetchMock = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
    const path = new URL(urlOf(input), 'http://localhost').pathname;
    if (path === '/api/health') {
      return Promise.resolve(
        json({ status: 'ok', service: 'api', uptimeSeconds: 1, timestamp: '2026-01-01T00:00:00Z' }),
      );
    }
    if (path === '/api/compare') return Promise.resolve(json(DIFF));
    if (path === '/api/review')
      return Promise.resolve(json({ error: { code: 'X', message: 'x' } }, 500));
    return Promise.reject(new Error(`Unexpected request to ${path}`));
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    reviewBodies: () =>
      fetchMock.mock.calls
        .filter(([input]) => urlOf(input) === '/api/review')
        .map(([, init]) =>
          typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
        ),
  };
}

async function compare(user: ReturnType<typeof userEvent.setup>, modified: string) {
  await user.click(screen.getByLabelText('Original (version A)'));
  await user.paste(ORIGINAL);
  await user.click(screen.getByLabelText('Modified (version B)'));
  await user.paste(modified);
  await user.type(screen.getByLabelText(/File name/), 'auth.js');
  await user.click(screen.getByRole('button', { name: 'Compare' }));
  await screen.findByRole('region', { name: 'Comparison result' });
}

const review = () => screen.getByRole('region', { name: 'AI review' });

describe('secrets in the changed code (ADR-054)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('blocks a review of code with a credential, without showing the credential', async () => {
    const api = mockApi();
    const user = userEvent.setup();
    render(<App />);
    await compare(user, WITH_TOKEN);

    expect(
      within(review()).getByText('The changed code contains a credential'),
    ).toBeInTheDocument();
    expect(
      within(review()).getByText(/Blocked: auth\.js, version B, line 1 contains a GitHub token/),
    ).toBeInTheDocument();
    expect(review()).not.toHaveTextContent(TOKEN);
    expect(within(review()).queryByRole('checkbox')).toBeNull();
    expect(within(review()).getByRole('button', { name: 'Review with AI' })).toBeDisabled();
    expect(api.reviewBodies()).toHaveLength(0);
  });

  it('sends a possible secret only after confirmation, and forgets it after a new comparison', async () => {
    const api = mockApi();
    const user = userEvent.setup();
    render(<App />);
    await compare(user, WITH_POSSIBLE);

    const button = within(review()).getByRole('button', { name: 'Review with AI' });
    expect(within(review()).getByText('The changed code may contain a secret')).toBeInTheDocument();
    expect(button).toBeDisabled();

    await user.click(within(review()).getByRole('checkbox', { name: /they are not real secrets/ }));
    expect(button).toBeEnabled();
    await user.click(button);
    expect(api.reviewBodies()[0]).toMatchObject({
      modified: WITH_POSSIBLE,
      acknowledgeSecretWarning: true,
    });

    // A new comparison asks again.
    await user.click(screen.getByRole('button', { name: 'Compare' }));
    expect(
      await within(review()).findByRole('checkbox', { name: /they are not real secrets/ }),
    ).not.toBeChecked();
  });

  it('says nothing and adds no confirmation flag for clean code', async () => {
    const api = mockApi();
    const user = userEvent.setup();
    render(<App />);
    await compare(user, 'const token = readToken();\n');
    expect(within(review()).queryByText(/may contain a secret|contains a credential/)).toBeNull();
    await user.click(within(review()).getByRole('button', { name: 'Review with AI' }));
    expect(api.reviewBodies()[0]).not.toHaveProperty('acknowledgeSecretWarning');
  });
});
