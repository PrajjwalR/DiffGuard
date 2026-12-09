import type {
  GitChanges,
  GitCommit,
  GitFileResult,
  GitInfo,
  GitVersion,
} from '@ai-code-reviewer/repo-scan/git';

/** Read-only Git operations the page can ask the scan worker for (Phase 6, ADR-047). */
export type GitOp =
  | { op: 'open' }
  | { op: 'log'; ref: string }
  | { op: 'changes'; base: string; target: GitVersion }
  | { op: 'read'; path: string; base: string; target: GitVersion };

export type GitOpenSummary =
  { kind: 'none' } | { kind: 'unsupported'; reason: string } | { kind: 'ok'; info: GitInfo };

export type GitOpResult<T extends GitOp> = T extends { op: 'open' }
  ? GitOpenSummary
  : T extends { op: 'log' }
    ? GitCommit[]
    : T extends { op: 'changes' }
      ? GitChanges
      : GitFileResult;
