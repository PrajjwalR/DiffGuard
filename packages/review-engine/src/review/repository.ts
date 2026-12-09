import {
  normalizeContextPath,
  REPOSITORY_MAP_LIMITS,
  renderRepositoryEntry,
  repositoryMapChars,
  repositoryMapFooter,
  repositoryMapHeader,
} from '@ai-code-reviewer/shared';
import type {
  ContextFile,
  RepositoryEntry,
  RepositoryMap,
  RepositorySummary,
  RequestedFile,
} from '@ai-code-reviewer/shared';
import type { PreparedContext } from '../context/prepare-context.js';

/**
 * What the AI knows about a map entry:
 *  - shown: its content is in the prompt as a context file.
 *  - supplied: the user supplied it, but the context builder left it out.
 *  - not_supplied: only its path and relationships are known.
 */
export type RepositoryEntryStatus = 'shown' | 'supplied' | 'not_supplied';

export interface PreparedRepositoryEntry {
  entry: RepositoryEntry;
  status: RepositoryEntryStatus;
  /** The entry as rendered in the map (see `renderRepositoryEntry`). */
  line: string;
}

export interface PreparedRepository {
  header: string;
  entries: PreparedRepositoryEntry[];
  footer: string | null;
  summary: RepositorySummary;
}

const key = (path: string) => normalizeContextPath(path).toLowerCase();

/** Marks each map entry as shown, supplied but left out, or not supplied. */
export function prepareRepository(
  map: RepositoryMap,
  supplied: readonly ContextFile[],
  context: PreparedContext,
): PreparedRepository {
  const shownKeys = new Set(context.promptFiles.map((file) => key(file.path)));
  const suppliedKeys = new Set(supplied.map((file) => key(file.path)));
  const entries = map.entries.map((entry): PreparedRepositoryEntry => {
    const entryKey = key(entry.path);
    return {
      entry,
      status: shownKeys.has(entryKey)
        ? 'shown'
        : suppliedKeys.has(entryKey)
          ? 'supplied'
          : 'not_supplied',
      line: renderRepositoryEntry(entry),
    };
  });
  return {
    header: repositoryMapHeader(map.changedPath),
    entries,
    footer: map.omittedEntries > 0 ? repositoryMapFooter(map.omittedEntries) : null,
    summary: {
      changedPath: map.changedPath,
      entries: entries.length,
      shownEntries: entries.filter((item) => item.status === 'shown').length,
      omittedEntries: map.omittedEntries,
      chars: repositoryMapChars(map),
    },
  };
}

export interface ValidatedRequests {
  requestedFiles: RequestedFile[];
  /** Requests dropped: malformed, not in the map, already supplied, unavailable, duplicate, or over the limit. */
  dropped: number;
}

/**
 * Keeps only file requests the user can act on: paths of map entries that
 * were not supplied and can be sent, each once, at most five. The path is
 * returned as written in the map, never as the model wrote it.
 */
export function validateRequestedFiles(
  raw: readonly unknown[],
  repository: PreparedRepository,
): ValidatedRequests {
  const requestable = new Map(
    repository.entries
      .filter((item) => item.status === 'not_supplied' && item.entry.availability === 'available')
      .map((item) => [key(item.entry.path), item.entry.path]),
  );
  const requestedFiles: RequestedFile[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const item of raw) {
    const candidate = item as { path?: unknown; reason?: unknown } | null;
    const path = typeof candidate?.path === 'string' ? candidate.path : null;
    const reason = typeof candidate?.reason === 'string' ? candidate.reason.trim() : '';
    const mapPath = path === null ? undefined : requestable.get(key(path));
    if (
      mapPath === undefined ||
      reason === '' ||
      seen.has(mapPath) ||
      requestedFiles.length >= REPOSITORY_MAP_LIMITS.maxRequestedFiles
    ) {
      dropped++;
      continue;
    }
    seen.add(mapPath);
    requestedFiles.push({
      path: mapPath,
      reason:
        reason.length > REPOSITORY_MAP_LIMITS.maxRequestReasonChars
          ? `${reason.slice(0, REPOSITORY_MAP_LIMITS.maxRequestReasonChars - 1)}…`
          : reason,
    });
  }
  return { requestedFiles, dropped };
}
