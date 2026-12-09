import type { ReadOutcome, ScanProgress, ScanResult } from '@ai-code-reviewer/repo-scan';
import type { FolderSource } from './folder-access';
import type { GitOp, GitOpResult } from './git-protocol';

/** Page → scan worker. Directory handles and File objects are structured-cloneable. */
export type ScanRequest =
  | { type: 'scan'; source: FolderSource }
  /** Re-read files the user chose to add to the review (after the scan). */
  | { type: 'read'; id: number; paths: string[] }
  /** Read-only Git data from the scanned folder (Phase 6). */
  | { type: 'git'; id: number; request: GitOp };

/** Scan worker → page. Only metadata, except for `read`, which the user asked for. */
export type ScanResponse =
  | { type: 'progress'; progress: ScanProgress }
  | { type: 'done'; result: ScanResult }
  | { type: 'error' }
  | { type: 'read'; id: number; outcomes: ReadOutcome[] }
  | { type: 'git'; id: number; ok: true; value: unknown }
  | { type: 'git'; id: number; ok: false; message: string };

export interface FolderScan {
  /** Rejects with an `AbortError` when cancelled. */
  result: Promise<ScanResult>;
  /**
   * Reads scanned files again, when the user adds them to the review. Fails
   * per file when a file changed since the scan or can no longer be read.
   */
  read: (paths: readonly string[]) => Promise<ReadOutcome[]>;
  /** Reads Git data from the folder, read-only. Rejects when the folder was released. */
  git: <T extends GitOp>(request: T) => Promise<GitOpResult<T>>;
  /** Stops the scan, or after it ends, releases the folder. Pending reads reject. */
  cancel: () => void;
}

/** Runs one scan; the folder stays readable (for `read`) until `cancel`. */
export interface FolderScanner {
  scan(source: FolderSource, onProgress: (progress: ScanProgress) => void): FolderScan;
}
