import { describe, expect, it, vi } from 'vitest';
import { createGitHubClient, GITHUB_LIMITS, parsePullRequestUrl } from './github-client';
import type { PullRequest, PullRequestFile } from './github-client';
import { loadPullRequestFile, loadRelatedFiles } from './pull-request-files';

const SHA_BASE = 'a'.repeat(40);
const SHA_HEAD = 'b'.repeat(40);

const PR: PullRequest = {
  number: 7,
  title: 'Price triples',
  state: 'open',
  html_url: 'https://github.com/shop/app/pull/7',
  changed_files: 3,
  user: { login: 'dev' },
  base: { ref: 'main', sha: SHA_BASE, repo: { full_name: 'shop/app' } },
  head: { ref: 'feature', sha: SHA_HEAD, repo: { full_name: 'fork/app' } },
};

const file = (overrides: Partial<PullRequestFile>): PullRequestFile => ({
  filename: 'src/price.ts',
  status: 'modified',
  additions: 1,
  deletions: 1,
  ...overrides,
});

const PRIVATE_KEY = ['-----BEGIN ', 'RSA PRIVATE', ' KEY-----\nabc'].join('');

/** A fake api.github.com: contents by "repo@sha:path". */
function fakeGitHub(contents: Record<string, string>, extra: Record<string, unknown> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn((url: string, init: RequestInit) => {
    calls.push({ url, init });
    const { pathname, searchParams } = new URL(url);
    const headers = { 'x-ratelimit-remaining': '42', 'x-ratelimit-reset': '1700000000' };
    const content = /^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/.exec(pathname);
    if (content) {
      const key = `${content[1]}@${searchParams.get('ref')}:${decodeURIComponent(content[2] ?? '')}`;
      const text = contents[key];
      return Promise.resolve(
        text === undefined
          ? new Response('{}', { status: 404, headers })
          : new Response(text, { status: 200, headers }),
      );
    }
    const body =
      extra[pathname + (searchParams.has('page') ? `?page=${searchParams.get('page')}` : '')];
    return Promise.resolve(
      body === undefined
        ? new Response('{}', { status: 404, headers })
        : new Response(JSON.stringify(body), { status: 200, headers }),
    );
  });
  return { fetch, calls };
}

describe('parsePullRequestUrl', () => {
  it('accepts pull request URLs and rejects everything else', () => {
    expect(parsePullRequestUrl('https://github.com/shop/app/pull/7')).toEqual({
      owner: 'shop',
      repo: 'app',
      number: 7,
    });
    expect(parsePullRequestUrl(' github.com/shop/app.js/pull/12/files#diff ')).toEqual({
      owner: 'shop',
      repo: 'app.js',
      number: 12,
    });
    for (const bad of [
      'https://gitlab.com/shop/app/pull/7',
      'https://github.com/shop/app/issues/7',
      'https://github.com/shop/app/pull/abc',
      'https://github.com/../app/pull/7',
      'https://evil.example/github.com/shop/app/pull/7',
      'javascript:alert(1)//github.com/a/b/pull/1',
    ]) {
      expect(parsePullRequestUrl(bad)).toBeNull();
    }
  });
});

describe('createGitHubClient', () => {
  it('calls only api.github.com, without cookies, and sends a token only when given', async () => {
    const anonymous = fakeGitHub({}, { '/repos/shop/app/pulls/7': PR });
    await createGitHubClient({ fetch: anonymous.fetch }).pullRequest({
      owner: 'shop',
      repo: 'app',
      number: 7,
    });
    expect(anonymous.calls[0]?.url).toBe('https://api.github.com/repos/shop/app/pulls/7');
    expect(anonymous.calls[0]?.init.credentials).toBe('omit');
    expect(anonymous.calls[0]?.init.headers).not.toHaveProperty('Authorization');

    const withToken = fakeGitHub({}, { '/repos/shop/app/pulls/7': PR });
    const client = createGitHubClient({
      token: ' github_pat_test0000000000 ',
      fetch: withToken.fetch,
    });
    await client.pullRequest({ owner: 'shop', repo: 'app', number: 7 });
    expect(withToken.calls[0]?.init.headers).toMatchObject({
      Authorization: 'Bearer github_pat_test0000000000',
    });
    expect(client.rateLimit()).toEqual({ remaining: 42, reset: 1700000000 });
  });

  it('never sends something that is not a GitHub token, such as an autofilled password', async () => {
    const github = fakeGitHub({}, { '/repos/shop/app/pulls/7': PR });
    for (const notAToken of ['MyS3cretPassw0rd!', 'ghp_', 'sk-ant-test-key-0000000000']) {
      const client = createGitHubClient({ token: notAToken, fetch: github.fetch });
      await expect(client.pullRequest({ owner: 'shop', repo: 'app', number: 7 })).rejects.toThrow(
        /not a GitHub token/,
      );
    }
    expect(github.calls).toHaveLength(0);
    for (const token of [
      'ghp_abcdefghij0123456789',
      'gho_abcdefghij0123',
      'github_pat_11ABC_xyz0123',
    ]) {
      await createGitHubClient({ token, fetch: github.fetch }).pullRequest({
        owner: 'shop',
        repo: 'app',
        number: 7,
      });
    }
    expect(github.calls).toHaveLength(3);
  });

  it('explains not found, bad tokens, rate limits, and unexpected responses', async () => {
    const ref = { owner: 'shop', repo: 'app', number: 7 };
    const respond = (status: number, headers: Record<string, string> = {}, body: unknown = {}) =>
      createGitHubClient({
        fetch: () => Promise.resolve(new Response(JSON.stringify(body), { status, headers })),
      });
    await expect(respond(404).pullRequest(ref)).rejects.toThrow(/add a read-only token/);
    await expect(respond(401).pullRequest(ref)).rejects.toThrow(/rejected the token/);
    await expect(
      respond(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1700000000' }).pullRequest(
        ref,
      ),
    ).rejects.toThrow(/request limit is used up/);
    await expect(respond(200, {}, { number: 'x' }).pullRequest(ref)).rejects.toThrow(
      /unexpected response/,
    );
  });

  it('pages through changed files and refuses oversized contents', async () => {
    const page = (n: number, count: number) =>
      Array.from({ length: count }, (_, i) => file({ filename: `src/f${n}-${i}.ts` }));
    const gh = fakeGitHub(
      { [`shop/app@${SHA_BASE}:big.ts`]: 'x'.repeat(GITHUB_LIMITS.maxFileBytes + 1) },
      {
        '/repos/shop/app/pulls/7/files?page=1': page(1, 100),
        '/repos/shop/app/pulls/7/files?page=2': page(2, 3),
      },
    );
    const client = createGitHubClient({ fetch: gh.fetch });
    expect(await client.files({ owner: 'shop', repo: 'app', number: 7 })).toHaveLength(103);
    expect(await client.content('shop/app', SHA_BASE, 'big.ts')).toEqual({ tooLarge: true });
    expect(await client.content('shop/app', SHA_BASE, 'missing.ts')).toBeNull();
  });
});

describe('loading pull request files', () => {
  const contents = {
    [`shop/app@${SHA_BASE}:src/price.ts`]: 'export const price = (n) => n * 2;\n',
    [`fork/app@${SHA_HEAD}:src/price.ts`]: 'export const price = (n) => n * 3;\n',
    [`shop/app@${SHA_BASE}:src/old-name.ts`]: 'old\n',
    [`fork/app@${SHA_HEAD}:src/new-name.ts`]: 'new\n',
    [`fork/app@${SHA_HEAD}:src/deploy.ts`]: `export const key = \`${PRIVATE_KEY}\`;\n`,
    [`fork/app@${SHA_HEAD}:src/logo.ts`]: 'a\u0000b',
    [`fork/app@${SHA_HEAD}:src/cart.ts`]: "import { price } from './price';\n",
  };

  it('loads base (A) from the base repository and head (B) from the fork', async () => {
    const gh = fakeGitHub(contents);
    const client = createGitHubClient({ fetch: gh.fetch });
    expect(await loadPullRequestFile(client, PR, file({}))).toEqual({
      ok: true,
      fileName: 'src/price.ts',
      original: 'export const price = (n) => n * 2;\n',
      modified: 'export const price = (n) => n * 3;\n',
      possibleSecrets: 0,
    });
    expect(
      await loadPullRequestFile(
        client,
        PR,
        file({
          filename: 'src/new-name.ts',
          status: 'renamed',
          previous_filename: 'src/old-name.ts',
        }),
      ),
    ).toMatchObject({ ok: true, original: 'old\n', modified: 'new\n' });
    expect(
      await loadPullRequestFile(client, PR, file({ filename: 'src/cart.ts', status: 'added' })),
    ).toMatchObject({ ok: true, original: '' });
  });

  it('never fetches excluded files, and refuses credentials and binaries', async () => {
    const gh = fakeGitHub(contents);
    const client = createGitHubClient({ fetch: gh.fetch });
    expect(await loadPullRequestFile(client, PR, file({ filename: '.env' }))).toMatchObject({
      ok: false,
    });
    expect(gh.calls.some((call) => call.url.includes('.env'))).toBe(false);
    expect(
      await loadPullRequestFile(client, PR, file({ filename: 'src/deploy.ts', status: 'added' })),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('can never be sent') as string });
    expect(
      await loadPullRequestFile(client, PR, file({ filename: 'src/logo.ts', status: 'added' })),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('Not UTF-8') as string });
  });

  it('adds the other changed files as related files, reporting what it skipped', async () => {
    const client = createGitHubClient({ fetch: fakeGitHub(contents).fetch });
    const { entries, problems } = await loadRelatedFiles(client, PR, [
      file({ filename: 'src/cart.ts', status: 'added' }),
      file({ filename: 'src/gone.ts', status: 'removed' }),
      file({ filename: 'src/deploy.ts', status: 'added' }),
      file({ filename: '.env' }),
    ]);
    expect(entries.map((entry) => [entry.path, entry.origin])).toEqual([['src/cart.ts', 'github']]);
    expect(problems.map((problem) => problem.path)).toEqual([
      'src/gone.ts',
      'src/deploy.ts',
      '.env',
    ]);
  });
});
