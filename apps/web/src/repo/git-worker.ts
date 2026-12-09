import { Buffer } from 'buffer';
import {
  openGitRepository,
  pathReaderFromRoot,
  workingFilesFromScan,
} from '@ai-code-reviewer/repo-scan/git';
import type { GitRepository } from '@ai-code-reviewer/repo-scan/git';
import type { ScanResult, ScanRoot } from '@ai-code-reviewer/repo-scan';
import type { GitOp, GitOpenSummary } from './git-protocol';

// isomorphic-git expects Node's Buffer; this module (and the library) loads only for Git requests.
(globalThis as { Buffer?: unknown }).Buffer ??= Buffer;

/**
 * Git reading inside the scan worker, read-only. Opened on the first Git
 * request for the scanned folder; only `.git` and the scan's analyzable
 * files can be read (ADR-047).
 */
export function createGitWorker(root: ScanRoot, result: ScanResult) {
  let opened: Promise<{ summary: GitOpenSummary; repository: GitRepository | null }> | null = null;
  const open = () => {
    opened ??= (async () => {
      const reader = pathReaderFromRoot(root);
      const repo = await openGitRepository(reader, workingFilesFromScan(result, reader));
      if (repo.kind !== 'ok') return { summary: repo, repository: null };
      return {
        summary: { kind: 'ok' as const, info: await repo.repository.info() },
        repository: repo.repository,
      };
    })();
    return opened;
  };

  return async (op: GitOp): Promise<unknown> => {
    const { summary, repository } = await open();
    if (op.op === 'open') return summary;
    if (!repository) throw new Error('This folder has no readable Git repository.');
    if (op.op === 'log') return repository.log(op.ref);
    if (op.op === 'changes') return repository.changes(op.base, op.target);
    return repository.readVersions(op.path, op.base, op.target);
  };
}
