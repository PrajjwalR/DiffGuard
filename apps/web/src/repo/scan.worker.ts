/// <reference lib="webworker" />
import '../zod-config';
import { fromDirectoryHandle, fromPathList, scanFolder } from '@ai-code-reviewer/repo-scan';
import type { ReadOutcome, ScanRoot, ScanSession } from '@ai-code-reviewer/repo-scan';
import type { GitOp } from './git-protocol';
import type { ScanRequest, ScanResponse } from './scan-protocol';

/**
 * Scans the selected folder off the main thread, so the page stays responsive.
 * Only metadata goes back to the page; file contents are read here and dropped.
 * Afterwards it keeps the file handles only, so that files the user adds to the
 * review can be re-read (`read`). The worker, and with it every handle, is
 * terminated when the user cancels, clears the folder, picks another one, or
 * leaves the page.
 */
const post = (message: ScanResponse) => {
  self.postMessage(message);
};

let session: ScanSession | null = null;
let root: ScanRoot | null = null;
let gitHandler: Promise<(op: GitOp) => Promise<unknown>> | null = null;

/** Git support is a separate chunk, loaded on the first Git request. */
const runGit = async (op: GitOp): Promise<unknown> => {
  if (!session || !root) throw new Error('No folder is selected.');
  const scanned = session.result;
  const folder = root;
  gitHandler ??= import('./git-worker').then(({ createGitWorker }) =>
    createGitWorker(folder, scanned),
  );
  return (await gitHandler)(op);
};

const readOne = async (path: string): Promise<ReadOutcome> => {
  if (!session) return { ok: false, path, reason: 'not-found' };
  try {
    return await session.readFile(path);
  } catch {
    return { ok: false, path, reason: 'not-found' };
  }
};

self.onmessage = (event: MessageEvent<ScanRequest>) => {
  const message = event.data;
  if (message.type === 'read') {
    void Promise.all(message.paths.map(readOne)).then((outcomes) => {
      post({ type: 'read', id: message.id, outcomes });
    });
    return;
  }
  if (message.type === 'git') {
    runGit(message.request).then(
      (value) => {
        post({ type: 'git', id: message.id, ok: true, value });
      },
      (error: unknown) => {
        post({
          type: 'git',
          id: message.id,
          ok: false,
          message:
            error instanceof Error && error.message
              ? `Git data could not be read: ${error.message}`
              : 'Git data could not be read.',
        });
      },
    );
    return;
  }
  const { source } = message;
  const scanRoot =
    source.kind === 'handle'
      ? fromDirectoryHandle(source.handle)
      : fromPathList(source.files, source.skippedDirectories);
  root = scanRoot;
  gitHandler = null;
  scanFolder(scanRoot, {
    onProgress: (progress) => {
      post({ type: 'progress', progress });
    },
  }).then(
    (scanned) => {
      session = scanned;
      post({ type: 'done', result: scanned.result });
    },
    () => {
      // The reason may include file names; it is not forwarded.
      post({ type: 'error' });
    },
  );
};
