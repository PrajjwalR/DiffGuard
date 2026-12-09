import {
  CONTEXT_LIMITS,
  contextPathProblem,
  describeSecretFinding,
} from '@ai-code-reviewer/shared';
import type { SecretFinding } from '@ai-code-reviewer/shared';
import { EXCLUSION_LABEL } from '@ai-code-reviewer/repo-scan';
import type { ExclusionReason, ReadOutcome } from '@ai-code-reviewer/repo-scan';
import { createEntry } from '../context/context-files';
import type { ContextFileEntry } from '../context/context-files';
import { formatNumber } from '../format';

export interface FolderReadResult {
  /** Files read and checked, ready to join the related files. */
  added: ContextFileEntry[];
  problems: { path: string; reason: string }[];
}

function readProblem(reason: 'not-found' | 'changed' | ExclusionReason): string {
  if (reason === 'not-found') return 'No longer in the folder, or it can no longer be read';
  if (reason === 'changed') {
    return 'Changed since the scan. Select the folder again to scan the new version';
  }
  return EXCLUSION_LABEL[reason];
}

/** Why a re-read file cannot be added, or null when it can. */
function addProblem(
  path: string,
  content: string,
  secrets: readonly SecretFinding[],
): string | null {
  const pathProblem = contextPathProblem(path);
  if (pathProblem) return pathProblem;
  if (content.length > CONTEXT_LIMITS.maxCharsPerFile) {
    return `Larger than ${formatNumber(CONTEXT_LIMITS.maxCharsPerFile)} characters`;
  }
  const blocked = secrets.find((finding) => finding.confidence === 'high');
  return blocked ? describeSecretFinding(blocked) : null;
}

/**
 * Re-reads files the user chose from the folder (the worker refuses files that
 * changed since the scan) and checks them again: path, size, credentials.
 * Rejects when the folder is no longer available.
 */
export async function readForReview(
  read: (paths: readonly string[]) => Promise<ReadOutcome[]>,
  paths: readonly string[],
): Promise<FolderReadResult> {
  const outcomes = await read(paths);
  const added: ContextFileEntry[] = [];
  const problems: { path: string; reason: string }[] = [];
  for (const item of outcomes) {
    if (!item.ok) {
      problems.push({ path: item.path, reason: readProblem(item.reason) });
      continue;
    }
    const problem = addProblem(item.path, item.content, item.secrets);
    if (problem) problems.push({ path: item.path, reason: problem });
    else added.push(createEntry(item.path, item.content, 'folder'));
  }
  return { added, problems };
}
