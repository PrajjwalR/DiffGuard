import { CONTEXT_LIMITS, detectSecrets, looksBinary } from '@ai-code-reviewer/shared';
import { EXCLUSION_LABEL, fileExclusion } from '@ai-code-reviewer/repo-scan';
import { createEntry } from '../context/context-files';
import type { ContextFileEntry } from '../context/context-files';
import type { GitHubClient, PullRequest, PullRequestFile } from './github-client';

const decoder = new TextDecoder('utf-8', { fatal: true });

function decode(bytes: Uint8Array): string | null {
  try {
    const text = decoder.decode(bytes);
    return looksBinary(text) ? null : text;
  } catch {
    return null;
  }
}

/** Why a changed file of a pull request cannot be loaded at all, or null. */
export function pullRequestFileProblem(file: PullRequestFile): string | null {
  const exclusion = fileExclusion(file.filename);
  if (exclusion) return `${EXCLUSION_LABEL[exclusion]}: never read`;
  if (file.status === 'unchanged') return 'Unchanged';
  return null;
}

/** The repository holding the head commit (a fork, or the base repository if the fork is gone). */
const headRepo = (pr: PullRequest) => pr.head.repo?.full_name ?? pr.base.repo.full_name;

type Text = { ok: true; text: string } | { ok: false; reason: string };

async function textAt(
  client: GitHubClient,
  repo: string,
  sha: string,
  path: string,
  signal?: AbortSignal,
): Promise<Text> {
  const content = await client.content(repo, sha, path, signal);
  if (content === null) return { ok: true, text: '' };
  if ('tooLarge' in content) return { ok: false, reason: 'Larger than 512 KB' };
  const text = decode(content.bytes);
  return text === null
    ? { ok: false, reason: 'Not UTF-8 text (binary or another encoding)' }
    : { ok: true, text };
}

export type LoadedPullRequestFile =
  | { ok: true; fileName: string; original: string; modified: string; possibleSecrets: number }
  | { ok: false; reason: string };

/** Both versions of one changed file: the base commit (A) and the head commit (B). */
export async function loadPullRequestFile(
  client: GitHubClient,
  pr: PullRequest,
  file: PullRequestFile,
  signal?: AbortSignal,
): Promise<LoadedPullRequestFile> {
  const problem = pullRequestFileProblem(file);
  if (problem) return { ok: false, reason: problem };
  const basePath = file.previous_filename ?? file.filename;
  const [before, after] = await Promise.all([
    file.status === 'added'
      ? Promise.resolve<Text>({ ok: true, text: '' })
      : textAt(client, pr.base.repo.full_name, pr.base.sha, basePath, signal),
    file.status === 'removed'
      ? Promise.resolve<Text>({ ok: true, text: '' })
      : textAt(client, headRepo(pr), pr.head.sha, file.filename, signal),
  ]);
  if (!before.ok) return before;
  if (!after.ok) return after;
  const secrets = [...detectSecrets(before.text), ...detectSecrets(after.text)];
  const blocked = secrets.find((finding) => finding.confidence === 'high');
  if (blocked) return { ok: false, reason: `Contains ${blocked.label}: it can never be sent` };
  return {
    ok: true,
    fileName: file.filename,
    original: before.text,
    modified: after.text,
    possibleSecrets: secrets.length,
  };
}

/**
 * Head versions of other changed files, as related files for the review
 * (origin `github`). Removed, excluded, and unreadable files are reported, never added.
 */
export async function loadRelatedFiles(
  client: GitHubClient,
  pr: PullRequest,
  files: readonly PullRequestFile[],
  signal?: AbortSignal,
): Promise<{ entries: ContextFileEntry[]; problems: { path: string; reason: string }[] }> {
  const entries: ContextFileEntry[] = [];
  const problems: { path: string; reason: string }[] = [];
  for (const file of files) {
    const problem =
      pullRequestFileProblem(file) ??
      (file.status === 'removed' ? 'Removed by the pull request' : null);
    if (problem) {
      problems.push({ path: file.filename, reason: problem });
      continue;
    }
    const text = await textAt(client, headRepo(pr), pr.head.sha, file.filename, signal);
    if (!text.ok) problems.push({ path: file.filename, reason: text.reason });
    else if (text.text.length > CONTEXT_LIMITS.maxCharsPerFile) {
      problems.push({ path: file.filename, reason: 'Larger than 50,000 characters' });
    } else {
      const entry = createEntry(file.filename, text.text, 'github');
      const blocked = entry.secrets.find((finding) => finding.confidence === 'high');
      if (blocked) problems.push({ path: file.filename, reason: `Contains ${blocked.label}` });
      else entries.push(entry);
    }
  }
  return { entries, problems };
}
