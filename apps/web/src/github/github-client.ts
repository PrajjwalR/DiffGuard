import { z } from 'zod';

/**
 * Read-only GitHub access from the browser (Phase 7, ADR-048). Requests go
 * straight to api.github.com; our API never sees GitHub data or tokens. A
 * token, when the user gives one, lives only in page memory and is sent only
 * to api.github.com. Responses are validated like any untrusted input.
 */
export const GITHUB_API = 'https://api.github.com';

export const GITHUB_LIMITS = {
  /** Changed files listed per pull request (GitHub returns at most 3,000). */
  maxFiles: 300,
  /** Bytes per file version loaded. */
  maxFileBytes: 512 * 1024,
} as const;

export interface PullRequestRef {
  owner: string;
  repo: string;
  number: number;
}

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;

/** `https://github.com/owner/repo/pull/12` (also `/files`, `#…`, without `https://`), or null. */
export function parsePullRequestUrl(text: string): PullRequestRef | null {
  const match =
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d{1,9})(?:[/?#].*)?$/i.exec(
      text.trim(),
    );
  if (!match) return null;
  const [, owner = '', repo = '', number = ''] = match;
  const valid = (name: string) => NAME.test(name) && name !== '.' && name !== '..';
  if (!valid(owner) || !valid(repo)) return null;
  return { owner, repo, number: Number(number) };
}

const repoSchema = z.object({
  full_name: z
    .string()
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)
    .refine((name) => name.split('/').every((part) => part !== '.' && part !== '..')),
});

const pullRequestSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  state: z.string(),
  html_url: z.string(),
  changed_files: z.number().int().nonnegative(),
  user: z.object({ login: z.string() }).nullable(),
  base: z.object({ ref: z.string(), sha: z.string().regex(/^[0-9a-f]{40}$/), repo: repoSchema }),
  head: z.object({
    ref: z.string(),
    sha: z.string().regex(/^[0-9a-f]{40}$/),
    /** null when the fork was deleted. */
    repo: repoSchema.nullable(),
  }),
});

export type PullRequest = z.infer<typeof pullRequestSchema>;

const fileSchema = z.object({
  filename: z.string().min(1),
  status: z.enum(['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged']),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  previous_filename: z.string().optional(),
});

export type PullRequestFile = z.infer<typeof fileSchema>;

export type GitHubErrorKind = 'not_found' | 'unauthorized' | 'rate_limited' | 'network' | 'invalid';

export class GitHubError extends Error {
  readonly kind: GitHubErrorKind;
  constructor(kind: GitHubErrorKind, message: string) {
    super(message);
    this.name = 'GitHubError';
    this.kind = kind;
  }
}

export interface RateLimit {
  remaining: number | null;
  /** Seconds since the epoch when the limit resets. */
  reset: number | null;
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/**
 * GitHub token prefixes (fine-grained `github_pat_`, classic and app tokens `gh?_`). Anything
 * else, such as a password the browser autofilled, is never sent to GitHub.
 */
export const GITHUB_TOKEN_PATTERN = /^(github_pat_|gh[pousr]_)[A-Za-z0-9_]{10,}$/;

export function createGitHubClient(options: { token?: string | null; fetch?: Fetch } = {}) {
  const doFetch: Fetch = options.fetch ?? ((input, init) => fetch(input, init));
  const token = options.token?.trim() || null;
  let rateLimit: RateLimit = { remaining: null, reset: null };

  async function request(path: string, accept: string, signal?: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: accept,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (token && !GITHUB_TOKEN_PATTERN.test(token)) {
      throw new GitHubError(
        'invalid',
        'That is not a GitHub token (they start with github_pat_ or ghp_). Remove it, or paste a read-only token.',
      );
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    let response: Response;
    try {
      // `omit`: no cookies or other ambient credentials ever go to GitHub.
      response = await doFetch(`${GITHUB_API}${path}`, {
        headers,
        credentials: 'omit',
        signal: signal ?? null,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      throw new GitHubError('network', 'Could not reach GitHub. Check your connection.');
    }
    const remaining = response.headers.get('x-ratelimit-remaining');
    const reset = response.headers.get('x-ratelimit-reset');
    rateLimit = {
      remaining: remaining === null ? null : Number(remaining),
      reset: reset === null ? null : Number(reset),
    };
    if (response.ok) return response;
    if (response.status === 404) {
      throw new GitHubError(
        'not_found',
        token
          ? 'Not found. Check the URL, and that your token can read this repository.'
          : 'Not found. Check the URL; for a private repository, add a read-only token.',
      );
    }
    if (response.status === 401) {
      throw new GitHubError('unauthorized', 'GitHub rejected the token. Check or remove it.');
    }
    if ((response.status === 403 || response.status === 429) && rateLimit.remaining === 0) {
      const when = rateLimit.reset ? new Date(rateLimit.reset * 1000).toLocaleTimeString() : null;
      throw new GitHubError(
        'rate_limited',
        `GitHub's request limit is used up${when ? ` until ${when}` : ''}.${token ? '' : ' A read-only token raises the limit.'}`,
      );
    }
    if (response.status === 403) {
      throw new GitHubError('unauthorized', 'GitHub refused access to this repository.');
    }
    throw new GitHubError('invalid', `GitHub answered with status ${response.status}.`);
  }

  async function json<T>(path: string, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
    const response = await request(path, 'application/vnd.github+json', signal);
    const parsed = schema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success)
      throw new GitHubError('invalid', 'GitHub returned an unexpected response.');
    return parsed.data;
  }

  return {
    rateLimit: () => rateLimit,

    pullRequest: (ref: PullRequestRef, signal?: AbortSignal) =>
      json(`/repos/${ref.owner}/${ref.repo}/pulls/${ref.number}`, pullRequestSchema, signal),

    /** Changed files, up to `GITHUB_LIMITS.maxFiles`. */
    async files(ref: PullRequestRef, signal?: AbortSignal) {
      const files: PullRequestFile[] = [];
      for (let page = 1; files.length < GITHUB_LIMITS.maxFiles; page++) {
        const batch = await json(
          `/repos/${ref.owner}/${ref.repo}/pulls/${ref.number}/files?per_page=100&page=${page}`,
          z.array(fileSchema),
          signal,
        );
        files.push(...batch);
        if (batch.length < 100) break;
      }
      return files.slice(0, GITHUB_LIMITS.maxFiles);
    },

    /** Raw bytes of a file at a commit; null when it does not exist there. */
    async content(repoFullName: string, sha: string, path: string, signal?: AbortSignal) {
      try {
        const response = await request(
          `/repos/${repoFullName}/contents/${encodePath(path)}?ref=${sha}`,
          'application/vnd.github.raw+json',
          signal,
        );
        const declared = Number(response.headers.get('content-length') ?? '0');
        if (declared > GITHUB_LIMITS.maxFileBytes) return { tooLarge: true as const };
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.byteLength > GITHUB_LIMITS.maxFileBytes) return { tooLarge: true as const };
        return { bytes };
      } catch (error) {
        if (error instanceof GitHubError && error.kind === 'not_found') return null;
        throw error;
      }
    },
  };
}

export type GitHubClient = ReturnType<typeof createGitHubClient>;
