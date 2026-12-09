import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReadOutcome, ScanProgress, ScanResult } from '@ai-code-reviewer/repo-scan';
import type { FolderSource } from '../repo/folder-access';
import type { FolderScan } from '../repo/scan-protocol';
import { workerScanner } from '../repo/worker-scanner';

export type FolderScanState =
  | { status: 'idle' }
  | { status: 'scanning'; progress: ScanProgress | null }
  /**
   * `id` is new for every scan, so per-scan UI state (selection) starts fresh.
   * `read` re-reads files the user adds to the review, until the folder is released.
   */
  | {
      status: 'done';
      id: number;
      result: ScanResult;
      read: (paths: readonly string[]) => Promise<ReadOutcome[]>;
      /** Read-only Git data of the folder (Phase 6). */
      git: FolderScan['git'];
    }
  | { status: 'cancelled' }
  | { status: 'error'; message: string };

let scanCount = 0;

/**
 * One folder scan at a time. Starting a new scan, cancelling, clearing, or
 * unmounting stops the current scan and releases the folder; no folder access
 * or file contents outlive it. After a scan the folder stays readable (file
 * handles only) so the user can add files to the review.
 */
export function useFolderScan() {
  const [state, setState] = useState<FolderScanState>({ status: 'idle' });
  const active = useRef<{ cancel: () => void } | null>(null);

  const stop = useCallback(() => {
    active.current?.cancel();
    active.current = null;
  }, []);

  useEffect(() => stop, [stop]);

  const start = useCallback(
    (source: FolderSource) => {
      stop();
      setState({ status: 'scanning', progress: null });
      const scan = workerScanner.scan(source, (progress) => {
        if (active.current === scan) setState({ status: 'scanning', progress });
      });
      active.current = scan;
      scan.result.then(
        (result) => {
          if (active.current !== scan) return;
          // Kept active: clearing, a new scan, or unmounting releases the folder.
          setState({ status: 'done', id: ++scanCount, result, read: scan.read, git: scan.git });
        },
        (error: unknown) => {
          if (active.current !== scan) return;
          active.current = null;
          setState(
            error instanceof DOMException && error.name === 'AbortError'
              ? { status: 'cancelled' }
              : { status: 'error', message: 'The folder could not be scanned. Try again.' },
          );
        },
      );
    },
    [stop],
  );

  const cancel = useCallback(() => {
    stop();
    setState({ status: 'cancelled' });
  }, [stop]);

  const clear = useCallback(() => {
    stop();
    setState({ status: 'idle' });
  }, [stop]);

  const fail = useCallback(
    (message: string) => {
      stop();
      setState({ status: 'error', message });
    },
    [stop],
  );

  return { state, start, cancel, clear, fail };
}
