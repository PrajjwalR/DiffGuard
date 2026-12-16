import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

const SHA_BASE = 'a'.repeat(40);
const SHA_HEAD = 'b'.repeat(40);
const TOKEN = 'github_pat_TEST_never_leaves_github';

const PR = {
  number: 7,
  title: 'Price triples',
  state: 'open',
  html_url: 'https://github.com/shop/app/pull/7',
  changed_files: 2,
  user: { login: 'dev' },
  base: { ref: 'main', sha: SHA_BASE, repo: { full_name: 'shop/app' } },
  head: { ref: 'feature', sha: SHA_HEAD, repo: { full_name: 'shop/app' } },
};
const FILES = [
  { filename: 'src/price.ts', status: 'modified', additions: 1, deletions: 1 },
  { filename: 'src/cart.ts', status: 'modified', additions: 2, deletions: 0 },
  { filename: '.env', status: 'modified', additions: 1, deletions: 1 },
];
const CONTENT: Record<string, string> = {
  [`${SHA_BASE}:src/price.ts`]: 'export const price = (n: number) => n * 2;\n',
  [`${SHA_HEAD}:src/price.ts`]: 'export const price = (n: number) => n * 3;\n',
  [`${SHA_HEAD}:src/cart.ts`]:
    "import { price } from './price';\nexport const total = () => price(1);\n",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'x-ratelimit-remaining': '4999' },
  });
const urlOf = (input: RequestInfo | URL) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

function mockNetwork() {
  const fetchMock = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
    const url = new URL(urlOf(input), 'http://localhost');
    if (url.pathname === '/api/health') {
      return Promise.resolve(
        json({ status: 'ok', service: 'api', uptimeSeconds: 1, timestamp: '2026-01-01T00:00:00Z' }),
      );
    }
    if (url.host === 'api.github.com') {
      if (url.pathname === '/repos/shop/app/pulls/7') return Promise.resolve(json(PR));
      if (url.pathname === '/repos/shop/app/pulls/7/files') return Promise.resolve(json(FILES));
      const content = /^\/repos\/shop\/app\/contents\/(.+)$/.exec(url.pathname);
      const text = content ? CONTENT[`${url.searchParams.get('ref')}:${content[1]}`] : undefined;
      return Promise.resolve(
        text === undefined ? json({}, 404) : new Response(text, { status: 200 }),
      );
    }
    return Promise.reject(new Error(`Unexpected request to ${url.href}`));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('GitHub pull requests (Phase 7)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads a pull request file into Step 1 and adds the others as related files', async () => {
    const fetchMock = mockNetwork();
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole('button', { name: 'GitHub PR' }));
    const panel = await screen.findByRole('region', { name: 'GitHub pull request' });

    await user.click(within(panel).getByText(/Private repository\? Add a read-only token/));
    const tokenField = within(panel).getByLabelText('Fine-grained personal access token');
    // A browser must not fill the site's saved password in here (it would go to GitHub).
    expect(tokenField).toHaveAttribute('autocomplete', 'new-password');
    await user.type(tokenField, TOKEN);
    await user.type(
      within(panel).getByLabelText('Pull request URL'),
      'https://github.com/shop/app/pull/7',
    );
    await user.click(within(panel).getByRole('button', { name: 'Load pull request' }));

    const files = await within(panel).findByRole('list', { name: 'Pull request files' });
    expect(within(panel).getByText('#7 Price triples')).toBeInTheDocument();
    expect(within(files).getByRole('button', { name: 'Load .env into Step 1' })).toBeDisabled();
    expect(within(files).getByText(/never read/)).toBeInTheDocument();

    await user.click(within(files).getByRole('button', { name: 'Load src/price.ts into Step 1' }));
    expect(
      await screen.findByText(/Loaded src\/price\.ts \(shop\/app#7\) into Step 1/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/File name/)).toHaveValue('src/price.ts');
    expect(screen.getByLabelText('Modified (version B)')).toHaveValue(
      'export const price = (n: number) => n * 3;\n',
    );

    await user.click(
      within(panel).getByRole('button', { name: 'Add the other changed files as related files' }),
    );
    expect(
      await within(panel).findByText(/Added 1 of 2 files to Related files/),
    ).toBeInTheDocument();
    const related = screen.getByRole('region', { name: /Related files/ });
    expect(within(related).getByText('GitHub')).toBeInTheDocument();

    // The token went only to api.github.com, never to our API; nothing was sent to our API.
    for (const [input, init] of fetchMock.mock.calls) {
      const url = new URL(urlOf(input), 'http://localhost');
      const headers = JSON.stringify(init?.headers ?? {});
      if (url.host === 'api.github.com') expect(headers).toContain(TOKEN);
      else {
        expect(headers).not.toContain(TOKEN);
        expect(typeof init?.body === 'string' ? init.body : '').not.toContain(TOKEN);
      }
    }
    expect(
      fetchMock.mock.calls
        .filter(([input]) => urlOf(input).startsWith('/api/'))
        .map(([input]) => urlOf(input)),
    ).toEqual(['/api/health']);

    // Closing the panel forgets the token.
    await user.click(within(panel).getByRole('button', { name: 'Close GitHub' }));
    await user.click(screen.getByRole('button', { name: 'GitHub PR' }));
    const reopened = await screen.findByRole('region', { name: 'GitHub pull request' });
    await user.click(within(reopened).getByText(/Private repository\?/));
    expect(within(reopened).getByLabelText('Fine-grained personal access token')).toHaveValue('');
  });

  it('explains a private or missing pull request without a token', async () => {
    mockNetwork();
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole('button', { name: 'GitHub PR' }));
    const panel = await screen.findByRole('region', { name: 'GitHub pull request' });
    await user.type(
      within(panel).getByLabelText('Pull request URL'),
      'https://github.com/shop/secret/pull/1',
    );
    await user.click(within(panel).getByRole('button', { name: 'Load pull request' }));
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      'for a private repository, add a read-only token',
    );
  });
});
