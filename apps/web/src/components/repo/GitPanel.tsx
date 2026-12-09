import type { GitChanges, GitCommit, GitInfo, GitVersion } from '@ai-code-reviewer/repo-scan/git';
import { FileDown, Files, GitCommitHorizontal, GitCompareArrows } from 'lucide-react';
import { MAX_EXTRA_CHANGES } from '../../changes/change-set';
import { useId, useState } from 'react';
import { Badge } from '../../ui/Badge';
import type { BadgeTone } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { formatNumber } from '../../format';
import type { FolderScan } from '../../repo/scan-protocol';
import styles from './GitPanel.module.css';

/** A change loaded from Git into Step 1. */
export interface GitLoadedChange {
  fileName: string;
  original: string;
  modified: string;
  /** Possible secrets found in either version (high-confidence ones are never loaded). */
  possibleSecrets: number;
  /** e.g. "main → working folder". */
  label: string;
}

const WORKING = 'working';
const RECENT_COMMITS = 20;

const STATUS: Readonly<Record<string, { letter: string; tone: BadgeTone; label: string }>> = {
  added: { letter: 'A', tone: 'success', label: 'Added' },
  modified: { letter: 'M', tone: 'accent', label: 'Modified' },
  deleted: { letter: 'D', tone: 'danger', label: 'Deleted' },
};

const short = (oid: string) => oid.slice(0, 7);
const toVersion = (value: string): GitVersion =>
  value === WORKING ? { kind: 'working' } : { kind: 'ref', ref: value };

type Repo = { info: GitInfo; commits: GitCommit[] };

function VersionSelect({
  label,
  value,
  onChange,
  repo,
  allowWorking,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  repo: Repo;
  allowWorking: boolean;
}) {
  const id = useId();
  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        {allowWorking && <option value={WORKING}>Working folder (uncommitted changes)</option>}
        <option value="HEAD">
          HEAD{repo.info.branch ? ` (${repo.info.branch})` : ''} · {short(repo.info.head)}
        </option>
        {repo.info.branches.length > 0 && (
          <optgroup label="Branches">
            {repo.info.branches.map((branch) => (
              <option key={branch} value={branch}>
                {branch}
              </option>
            ))}
          </optgroup>
        )}
        {repo.info.tags.length > 0 && (
          <optgroup label="Tags">
            {repo.info.tags.map((tag) => (
              <option key={tag} value={tag}>
                {tag}
              </option>
            ))}
          </optgroup>
        )}
        <optgroup label="Recent commits">
          {repo.commits.map((commit) => (
            <option key={commit.oid} value={commit.oid}>
              {short(commit.oid)} · {commit.subject}
            </option>
          ))}
        </optgroup>
      </select>
    </div>
  );
}

interface GitPanelProps {
  git: FolderScan['git'];
  onLoad: (change: GitLoadedChange) => void;
  /** Several changed files to review together (Stage 8.3); the first fills Step 1. */
  onLoadMany: (changes: readonly GitLoadedChange[], label: string) => void;
}

/**
 * Phase 6: read-only Git history of the selected folder. Choose two versions,
 * see which analyzable files changed, and load one file's two versions into
 * Step 1. Git data is read in the browser worker and never sent.
 */
export function GitPanel({ git, onLoad, onLoadMany }: GitPanelProps) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [repo, setRepo] = useState<
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'none' }
    | { status: 'unsupported' | 'error'; message: string }
    | ({ status: 'ready' } & Repo)
  >({ status: 'idle' });
  const [base, setBase] = useState('HEAD');
  const [target, setTarget] = useState(WORKING);
  const [changes, setChanges] = useState<
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'error'; message: string }
    | ({ status: 'ready'; base: string; target: string } & GitChanges)
  >({ status: 'idle' });
  const [loading, setLoading] = useState<string | null>(null);
  const [problems, setProblems] = useState<ReadonlyMap<string, string>>(new Map());
  const headingId = useId();

  /** Reading `.git` starts only when the user asks for it. */
  const readHistory = () => {
    setRepo({ status: 'loading' });
    git({ op: 'open' })
      .then(async (opened) => {
        if (opened.kind === 'none') setRepo({ status: 'none' });
        else if (opened.kind === 'unsupported') {
          setRepo({ status: 'unsupported', message: opened.reason });
        } else {
          const commits = await git({ op: 'log', ref: 'HEAD' });
          setRepo({
            status: 'ready',
            info: opened.info,
            commits: commits.slice(0, RECENT_COMMITS),
          });
        }
      })
      .catch((error: unknown) => {
        if (!(error instanceof DOMException)) {
          setRepo({
            status: 'error',
            message: error instanceof Error ? error.message : 'Git data could not be read.',
          });
        }
      });
  };

  if (repo.status === 'none') return null;

  const describe = (value: string) =>
    value === WORKING ? 'working folder' : /^[0-9a-f]{40}$/.test(value) ? short(value) : value;

  const showChanges = () => {
    setPicked(new Set());
    setChanges({ status: 'loading' });
    setProblems(new Map());
    git({ op: 'changes', base, target: toVersion(target) }).then(
      (result) => {
        setChanges({ status: 'ready', base, target, ...result });
      },
      (error: unknown) => {
        setChanges({
          status: 'error',
          message: error instanceof Error ? error.message : 'Git data could not be read.',
        });
      },
    );
  };

  const load = (path: string, from: string, to: string) => {
    setLoading(path);
    git({ op: 'read', path, base: from, target: toVersion(to) }).then(
      (result) => {
        setLoading(null);
        if (!result.ok) {
          setProblems((current) => new Map(current).set(path, result.reason));
          return;
        }
        onLoad({
          fileName: result.path,
          original: result.original,
          modified: result.modified,
          possibleSecrets: result.secrets.length,
          label: `${describe(from)} → ${describe(to)}`,
        });
      },
      (error: unknown) => {
        setLoading(null);
        setProblems((current) =>
          new Map(current).set(
            path,
            error instanceof Error ? error.message : 'Git data could not be read.',
          ),
        );
      },
    );
  };

  /** Reads every picked file; loads the ones that can be loaded, reports the rest. */
  const loadPicked = async (paths: readonly string[], from: string, to: string) => {
    setLoading('picked');
    const loaded: GitLoadedChange[] = [];
    const failed = new Map<string, string>();
    for (const path of paths) {
      try {
        const result = await git({ op: 'read', path, base: from, target: toVersion(to) });
        if (result.ok) {
          loaded.push({
            fileName: result.path,
            original: result.original,
            modified: result.modified,
            possibleSecrets: result.secrets.length,
            label: '',
          });
        } else failed.set(path, result.reason);
      } catch (error) {
        failed.set(path, error instanceof Error ? error.message : 'Git data could not be read.');
      }
    }
    setLoading(null);
    setProblems(failed);
    if (loaded.length > 0) onLoadMany(loaded, `${describe(from)} → ${describe(to)}`);
  };

  return (
    <section className={styles.panel} aria-labelledby={headingId}>
      <div className={styles.head}>
        <h3 id={headingId} className={styles.heading}>
          <GitCommitHorizontal size={15} aria-hidden /> Git history
        </h3>
        {repo.status === 'ready' && (
          <span className={styles.muted}>
            {repo.info.branch ? `On ${repo.info.branch}` : 'Detached HEAD'} ·{' '}
            {short(repo.info.head)}
          </span>
        )}
      </div>

      {repo.status === 'idle' || repo.status === 'loading' ? (
        <div className={styles.intro}>
          <Button
            size="sm"
            icon={<GitCommitHorizontal size={14} aria-hidden />}
            onClick={readHistory}
            disabled={repo.status === 'loading'}
          >
            {repo.status === 'loading' ? 'Reading Git history…' : 'Read Git history'}
          </Button>
          <span className={styles.muted}>
            This folder is a Git repository. Compare two commits or branches, or your uncommitted
            changes, and load a changed file into Step 1. Reads the .git folder here in your
            browser, read-only; nothing is sent.
          </span>
        </div>
      ) : repo.status !== 'ready' ? (
        <p className={styles.muted}>{repo.message}</p>
      ) : (
        <>
          <div className={styles.controls}>
            <VersionSelect
              label="From"
              value={base}
              onChange={setBase}
              repo={repo}
              allowWorking={false}
            />
            <VersionSelect
              label="To"
              value={target}
              onChange={setTarget}
              repo={repo}
              allowWorking
            />
            <Button
              size="sm"
              icon={<GitCompareArrows size={14} aria-hidden />}
              onClick={showChanges}
              disabled={changes.status === 'loading' || base === target}
            >
              {changes.status === 'loading' ? 'Comparing…' : 'Show changed files'}
            </Button>
          </div>

          {changes.status === 'error' && (
            <p className={styles.problem} role="alert">
              {changes.message}
            </p>
          )}
          {changes.status === 'ready' && (
            <>
              <p className={styles.muted} role="status">
                {changes.changes.length === 0
                  ? `No analyzable files changed between ${describe(changes.base)} and ${describe(changes.target)}.`
                  : `${formatNumber(changes.changes.length)} changed ${changes.changes.length === 1 ? 'file' : 'files'} between ${describe(changes.base)} and ${describe(changes.target)}.`}
                {changes.excluded > 0 &&
                  ` ${formatNumber(changes.excluded)} excluded ${changes.excluded === 1 ? 'file' : 'files'} (for example secrets) changed too; never read or shown.`}
                {changes.truncated && ' Only the first 2,000 are listed.'}
              </p>
              {changes.changes.length > 0 && (
                <ul className={styles.list} aria-label="Changed files">
                  {changes.changes.map((change) => {
                    const status = STATUS[change.status] ?? STATUS.modified;
                    const problem = problems.get(change.path);
                    return (
                      <li key={change.path}>
                        <div className={styles.row}>
                          <input
                            type="checkbox"
                            className={styles.pick}
                            aria-label={`Review ${change.path} together`}
                            checked={picked.has(change.path)}
                            disabled={
                              loading !== null ||
                              (!picked.has(change.path) && picked.size >= MAX_EXTRA_CHANGES + 1)
                            }
                            onChange={() => {
                              setPicked((current) => {
                                const next = new Set(current);
                                if (next.has(change.path)) next.delete(change.path);
                                else next.add(change.path);
                                return next;
                              });
                            }}
                          />
                          <Badge tone={status?.tone ?? 'neutral'}>
                            <span title={status?.label}>{status?.letter}</span>
                          </Badge>
                          <span className={styles.path}>{change.path}</span>
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<FileDown size={13} aria-hidden />}
                            aria-label={`Load ${change.path} into Step 1`}
                            disabled={loading !== null}
                            onClick={() => {
                              load(change.path, changes.base, changes.target);
                            }}
                          >
                            {loading === change.path ? 'Loading…' : 'Load into Step 1'}
                          </Button>
                        </div>
                        {problem && <p className={styles.problem}>{problem}</p>}
                      </li>
                    );
                  })}
                </ul>
              )}
              {changes.changes.length > 1 && (
                <div className={styles.multi}>
                  <Button
                    size="sm"
                    icon={<Files size={14} aria-hidden />}
                    disabled={picked.size < 2 || loading !== null}
                    onClick={() => {
                      void loadPicked(
                        changes.changes.filter((c) => picked.has(c.path)).map((c) => c.path),
                        changes.base,
                        changes.target,
                      );
                    }}
                  >
                    {loading === 'picked'
                      ? 'Loading…'
                      : `Review ${picked.size > 1 ? `${picked.size} files` : 'selected files'} together`}
                  </Button>
                  <span className={styles.muted}>
                    Tick up to {MAX_EXTRA_CHANGES + 1} files: one AI review covers them all and
                    checks how they fit together.
                  </span>
                </div>
              )}
            </>
          )}
          <p className={styles.muted}>
            Read-only, here in your browser: nothing in the repository is changed, and nothing is
            sent until you review. Only files that can be analyzed are compared.
          </p>
        </>
      )}
    </section>
  );
}
