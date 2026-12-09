import type { ReadOutcome, ScanResult } from '@ai-code-reviewer/repo-scan';
import type { GitOp, GitOpResult } from './git-protocol';
import type { FolderScanner, ScanRequest, ScanResponse } from './scan-protocol';

const aborted = () => new DOMException('Folder released', 'AbortError');

/**
 * Runs each scan in its own worker. After the scan, the worker keeps only the
 * file handles (no contents), so files the user adds to the review can be
 * re-read; it is terminated when the folder is cleared, another folder is
 * selected, or the page closes.
 */
export const workerScanner: FolderScanner = {
  scan(source, onProgress) {
    const worker = new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' });
    const reads = new Map<number, (outcomes: ReadOutcome[] | null) => void>();
    const gitRequests = new Map<
      number,
      { resolve: (value: unknown) => void; reject: (error: Error) => void }
    >();
    let nextRead = 0;
    let released = false;
    let settle: ((error: DOMException | Error | null, result?: ScanResult) => void) | null = null;
    const result = new Promise<ScanResult>((resolve, reject) => {
      settle = (error, value) => {
        settle = null;
        if (error || !value) {
          worker.terminate();
          reject(error ?? new Error('Scan failed'));
        } else resolve(value);
      };
    });
    const post = (message: ScanRequest) => {
      worker.postMessage(message);
    };
    worker.onmessage = (event: MessageEvent<ScanResponse>) => {
      const message = event.data;
      if (message.type === 'progress') onProgress(message.progress);
      else if (message.type === 'done') settle?.(null, message.result);
      else if (message.type === 'read') {
        reads.get(message.id)?.(message.outcomes);
        reads.delete(message.id);
      } else if (message.type === 'git') {
        const pending = gitRequests.get(message.id);
        gitRequests.delete(message.id);
        if (message.ok) pending?.resolve(message.value);
        else pending?.reject(new Error(message.message));
      } else settle?.(new Error('The folder could not be scanned.'));
    };
    worker.onerror = () => {
      settle?.(new Error('The folder could not be scanned.'));
    };
    post({ type: 'scan', source });
    return {
      result,
      read: (paths) => {
        if (released) return Promise.reject(aborted());
        const id = ++nextRead;
        return new Promise<ReadOutcome[]>((resolve, reject) => {
          reads.set(id, (outcomes) => {
            if (outcomes) resolve(outcomes);
            else reject(aborted());
          });
          post({ type: 'read', id, paths: [...paths] });
        });
      },
      git: <T extends GitOp>(request: T) => {
        if (released) return Promise.reject(aborted());
        const id = ++nextRead;
        return new Promise<GitOpResult<T>>((resolve, reject) => {
          gitRequests.set(id, {
            resolve: (value) => {
              resolve(value as GitOpResult<T>);
            },
            reject,
          });
          post({ type: 'git', id, request });
        });
      },
      cancel: () => {
        released = true;
        settle?.(aborted());
        worker.terminate();
        for (const finish of reads.values()) finish(null);
        reads.clear();
        for (const pending of gitRequests.values()) pending.reject(aborted());
        gitRequests.clear();
      },
    };
  },
};
