import { FileDown, Files, GitPullRequest, KeyRound, ListPlus, ShieldCheck, X } from 'lucide-react';
import { MAX_EXTRA_CHANGES } from '../../changes/change-set';
import { useId, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import type { ContextFileEntry } from '../../context/context-files';
import { formatNumber } from '../../format';
import {
  createGitHubClient,
  GitHubError,
  GITHUB_LIMITS,
  parsePullRequestUrl,
} from '../../github/github-client';
import type { PullRequest, PullRequestFile, PullRequestRef } from '../../github/github-client';
import {
  loadPullRequestFile,
  loadRelatedFiles,
  pullRequestFileProblem,
} from '../../github/pull-request-files';
import { Badge } from '../../ui/Badge';
import type { BadgeTone } from '../../ui/Badge';
import { Button, IconButton } from '../../ui/Button';
import { Callout } from '../../ui/Callout';
import styles from './GitHubPanel.module.css';

/** A pull request file loaded into Step 1. */
export interface PullRequestChange {
  fileName: string;
  original: string;
  modified: string;
  possibleSecrets: number;
  /** e.g. "octocat/hello#12". */
  label: string;
}

const STATUS: Readonly<Record<PullRequestFile['status'], { letter: string; tone: BadgeTone }>> = {
  added: { letter: 'A', tone: 'success' },
  removed: { letter: 'D', tone: 'danger' },
  modified: { letter: 'M', tone: 'accent' },
  renamed: { letter: 'R', tone: 'accent' },
  copied: { letter: 'C', tone: 'accent' },
  changed: { letter: 'M', tone: 'accent' },
  unchanged: { letter: '·', tone: 'neutral' },
};

const message = (error: unknown) =>
  error instanceof GitHubError ? error.message : 'GitHub could not be reached.';

interface GitHubPanelProps {
  onLoad: (change: PullRequestChange) => void;
  /** Several changed files to review together (Stage 8.3); the first fills Step 1. */
  onLoadMany: (changes: readonly PullRequestChange[], label: string) => void;
  /** Adds files to Related files; returns the ones it skipped, with reasons. */
  onAddRelated: (entries: ContextFileEntry[]) => { path: string; reason: string }[];
  onClose: () => void;
}

/**
 * Phase 7: a GitHub pull request, read-only, straight from the browser. Public
 * repositories need no login; a fine-grained read-only token (kept in this
 * component's memory only) opens private ones. Nothing reaches our API until
 * the user compares or reviews.
 */
export function GitHubPanel({ onLoad, onLoadMany, onAddRelated, onClose }: GitHubPanelProps) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [state, setState] = useState<
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'error'; message: string }
    | { status: 'ready'; ref: PullRequestRef; pr: PullRequest; files: PullRequestFile[] }
  >({ status: 'idle' });
  const [busy, setBusy] = useState<string | null>(null);
  const [problems, setProblems] = useState<ReadonlyMap<string, string>>(new Map());
  const [loadedPath, setLoadedPath] = useState<string | null>(null);
  const [relatedResult, setRelatedResult] = useState<string | null>(null);
  const urlId = useId();
  const tokenId = useId();
  const client = useMemo(() => createGitHubClient({ token }), [token]);
  const parsed = parsePullRequestUrl(url);

  const loadPullRequest = (event: FormEvent) => {
    event.preventDefault();
    if (!parsed) return;
    setState({ status: 'loading' });
    setProblems(new Map());
    setLoadedPath(null);
    setRelatedResult(null);
    setPicked(new Set());
    Promise.all([client.pullRequest(parsed), client.files(parsed)]).then(
      ([pr, files]) => {
        setState({ status: 'ready', ref: parsed, pr, files });
      },
      (error: unknown) => {
        setState({ status: 'error', message: message(error) });
      },
    );
  };

  const loadFile = (pr: PullRequest, ref: PullRequestRef, file: PullRequestFile) => {
    setBusy(file.filename);
    loadPullRequestFile(client, pr, file).then(
      (result) => {
        setBusy(null);
        if (!result.ok) {
          setProblems((current) => new Map(current).set(file.filename, result.reason));
          return;
        }
        setLoadedPath(file.filename);
        setRelatedResult(null);
        onLoad({
          fileName: result.fileName,
          original: result.original,
          modified: result.modified,
          possibleSecrets: result.possibleSecrets,
          label: `${ref.owner}/${ref.repo}#${ref.number}`,
        });
      },
      (error: unknown) => {
        setBusy(null);
        setProblems((current) => new Map(current).set(file.filename, message(error)));
      },
    );
  };

  /** Loads every picked file; the ones that cannot be loaded are reported. */
  const loadPicked = async (pr: PullRequest, ref: PullRequestRef, files: PullRequestFile[]) => {
    setBusy('picked');
    const loaded: PullRequestChange[] = [];
    const failed = new Map<string, string>();
    for (const file of files) {
      try {
        const result = await loadPullRequestFile(client, pr, file);
        if (result.ok) {
          loaded.push({
            fileName: result.fileName,
            original: result.original,
            modified: result.modified,
            possibleSecrets: result.possibleSecrets,
            label: '',
          });
        } else failed.set(file.filename, result.reason);
      } catch (error) {
        failed.set(file.filename, message(error));
      }
    }
    setBusy(null);
    setProblems(failed);
    if (loaded.length > 0) {
      setLoadedPath(null);
      onLoadMany(loaded, `${ref.owner}/${ref.repo}#${ref.number}`);
    }
  };

  const addOthers = (pr: PullRequest, files: PullRequestFile[]) => {
    setBusy('related');
    setRelatedResult(null);
    loadRelatedFiles(client, pr, files).then(
      ({ entries, problems: readProblems }) => {
        setBusy(null);
        const notMerged = onAddRelated(entries);
        const added = entries.length - notMerged.length;
        const skipped = [...readProblems, ...notMerged];
        setRelatedResult(
          `Added ${formatNumber(added)} of ${formatNumber(files.length)} ${files.length === 1 ? 'file' : 'files'} to Related files.${
            skipped.length > 0
              ? ` Not added: ${skipped.map((item) => `${item.path} (${item.reason})`).join('; ')}.`
              : ''
          }`,
        );
      },
      (error: unknown) => {
        setBusy(null);
        setRelatedResult(message(error));
      },
    );
  };

  const remaining = client.rateLimit().remaining;

  return (
    <section className={styles.panel} aria-label="GitHub pull request">
      <div className={styles.head}>
        <h3 className={styles.heading}>
          <GitPullRequest size={15} aria-hidden /> Load a GitHub pull request
        </h3>
        <IconButton aria-label="Close GitHub" title="Close" onClick={onClose}>
          <X size={15} aria-hidden />
        </IconButton>
      </div>

      <form className={styles.form} onSubmit={loadPullRequest}>
        <label htmlFor={urlId} className={styles.label}>
          Pull request URL
        </label>
        <div className={styles.row}>
          <input
            id={urlId}
            className={styles.input}
            value={url}
            onChange={(event) => {
              setUrl(event.target.value);
            }}
            placeholder="https://github.com/owner/repo/pull/123"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={url.trim() !== '' && !parsed}
          />
          <Button
            type="submit"
            size="sm"
            variant="primary"
            disabled={!parsed || state.status === 'loading'}
          >
            {state.status === 'loading' ? 'Loading…' : 'Load pull request'}
          </Button>
        </div>
        {url.trim() !== '' && !parsed && (
          <p className={styles.problem}>Enter a github.com pull request URL.</p>
        )}
        <details className={styles.tokenBox}>
          <summary>
            <KeyRound size={13} aria-hidden /> Private repository? Add a read-only token
          </summary>
          <label htmlFor={tokenId} className={styles.label}>
            Fine-grained personal access token
          </label>
          <div className={styles.row}>
            <input
              id={tokenId}
              className={styles.input}
              type="password"
              name="github-token"
              value={token}
              onChange={(event) => {
                setToken(event.target.value);
              }}
              // Not "off": browsers ignore it on password fields and fill in the site password.
              autoComplete="new-password"
              data-1p-ignore
              data-lpignore="true"
              data-bwignore
              spellCheck={false}
            />
            <Button
              size="sm"
              variant="ghost"
              disabled={token === ''}
              onClick={() => {
                setToken('');
              }}
            >
              Forget token
            </Button>
          </div>
          <p className={styles.muted}>
            Create one on GitHub with access to this repository only and two read-only permissions:
            Pull requests and Contents. It stays in this page's memory, is sent only to
            api.github.com, and is gone when you close this panel or leave the page.
          </p>
        </details>
      </form>

      {state.status === 'error' && (
        <Callout tone="danger" role="alert">
          {state.message}
        </Callout>
      )}

      {state.status === 'ready' && (
        <div className={styles.result}>
          <p className={styles.prTitle}>
            <strong>
              #{state.pr.number} {state.pr.title}
            </strong>{' '}
            <Badge>{state.pr.state}</Badge>
          </p>
          <p className={styles.muted}>
            {state.pr.base.ref} ← {state.pr.head.ref}
            {state.pr.user ? ` · by ${state.pr.user.login}` : ''} ·{' '}
            {formatNumber(state.pr.changed_files)} changed{' '}
            {state.pr.changed_files === 1 ? 'file' : 'files'}
            {state.pr.changed_files > GITHUB_LIMITS.maxFiles &&
              ` (the first ${GITHUB_LIMITS.maxFiles} are listed)`}
          </p>
          <ul className={styles.list} aria-label="Pull request files">
            {state.files.map((file) => {
              const status = STATUS[file.status];
              const problem = problems.get(file.filename) ?? pullRequestFileProblem(file);
              return (
                <li key={file.filename} data-loaded={loadedPath === file.filename}>
                  <div className={styles.fileRow}>
                    <input
                      type="checkbox"
                      className={styles.pick}
                      aria-label={`Review ${file.filename} together`}
                      checked={picked.has(file.filename)}
                      disabled={
                        busy !== null ||
                        pullRequestFileProblem(file) !== null ||
                        (!picked.has(file.filename) && picked.size >= MAX_EXTRA_CHANGES + 1)
                      }
                      onChange={() => {
                        setPicked((current) => {
                          const next = new Set(current);
                          if (next.has(file.filename)) next.delete(file.filename);
                          else next.add(file.filename);
                          return next;
                        });
                      }}
                    />
                    <Badge tone={status.tone}>{status.letter}</Badge>
                    <span className={styles.path}>
                      {file.previous_filename ? `${file.previous_filename} → ` : ''}
                      {file.filename}
                    </span>
                    <span className={styles.stats}>
                      +{file.additions} −{file.deletions}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<FileDown size={13} aria-hidden />}
                      aria-label={`Load ${file.filename} into Step 1`}
                      disabled={busy !== null || pullRequestFileProblem(file) !== null}
                      onClick={() => {
                        loadFile(state.pr, state.ref, file);
                      }}
                    >
                      {busy === file.filename ? 'Loading…' : 'Load into Step 1'}
                    </Button>
                  </div>
                  {problem && <p className={styles.problem}>{problem}</p>}
                </li>
              );
            })}
          </ul>
          {state.files.length > 1 && (
            <div className={styles.related}>
              <Button
                size="sm"
                icon={<Files size={14} aria-hidden />}
                disabled={picked.size < 2 || busy !== null}
                onClick={() => {
                  void loadPicked(
                    state.pr,
                    state.ref,
                    state.files.filter((file) => picked.has(file.filename)),
                  );
                }}
              >
                {busy === 'picked'
                  ? 'Loading…'
                  : `Review ${picked.size > 1 ? `${picked.size} files` : 'selected files'} together`}
              </Button>
              <span className={styles.muted}>
                Tick up to {MAX_EXTRA_CHANGES + 1} files: one AI review covers them all and checks
                how they fit together.
              </span>
            </div>
          )}
          {loadedPath && (
            <div className={styles.related}>
              <Button
                size="sm"
                icon={<ListPlus size={14} aria-hidden />}
                disabled={busy !== null}
                onClick={() => {
                  addOthers(
                    state.pr,
                    state.files.filter((file) => file.filename !== loadedPath),
                  );
                }}
              >
                {busy === 'related' ? 'Adding…' : 'Add the other changed files as related files'}
              </Button>
              <span className={styles.muted}>
                Their new versions join Related files (limits {formatNumber(20)} files and{' '}
                {formatNumber(150_000)} characters), so the review sees how the pull request fits
                together.
              </span>
              {relatedResult && (
                <p className={styles.muted} role="status">
                  {relatedResult}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      <p className={styles.privacy}>
        <ShieldCheck size={13} aria-hidden /> Read-only, from your browser straight to GitHub: our
        server never sees GitHub data or your token. Nothing is sent to the AI provider until you
        click Review with AI.
        {remaining !== null && ` GitHub requests left this hour: ${formatNumber(remaining)}.`}
      </p>
    </section>
  );
}
