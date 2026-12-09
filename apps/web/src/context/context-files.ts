import {
  CONTEXT_LIMITS,
  contextPathProblem,
  describeSecretFinding,
  detectSecrets,
  looksBinary,
  normalizeContextPath,
  SUPPORTED_CONTEXT_EXTENSIONS,
} from '@ai-code-reviewer/shared';
import type { ContextFile, RepositoryMap, SecretFinding } from '@ai-code-reviewer/shared';
import { formatNumber } from '../format';

/** A related file the user added. `path` stays editable until review; content does not. */
export interface ContextFileEntry {
  id: string;
  path: string;
  content: string;
  /** Found once when the file is added (content cannot change afterwards). */
  secrets: readonly SecretFinding[];
  /** The user confirmed that the `possible` secret findings are not real secrets. */
  secretsAcknowledged: boolean;
  /** Added by hand (picker, drop, paste), from the selected project folder, or from a GitHub pull request. */
  origin: 'manual' | 'folder' | 'github';
}

export interface RejectedFile {
  name: string;
  reason: string;
}

let nextId = 0;
const newEntryId = () => `ctx-${++nextId}`;

/** A new related file entry. The browser runs the same secret check the API enforces. */
export function createEntry(
  path: string,
  content: string,
  origin: ContextFileEntry['origin'] = 'manual',
): ContextFileEntry {
  return {
    id: newEntryId(),
    path,
    content,
    secrets: detectSecrets(content),
    secretsAcknowledged: false,
    origin,
  };
}

/** Lower-case normalized path, for comparing entries with folder paths. */
export const entryKey = (path: string) => normalizeContextPath(path).toLowerCase();

/** Possible (overridable) secret findings of an entry. */
export const possibleSecrets = (entry: ContextFileEntry) =>
  entry.secrets.filter((finding) => finding.confidence === 'possible');

/** `accept` value for the file picker; validation still runs on every file. */
export const CONTEXT_FILE_ACCEPT = SUPPORTED_CONTEXT_EXTENSIONS.map((ext) => `.${ext}`).join(',');

/** Bytes read to decide whether a file is binary. */
const BINARY_SNIFF_BYTES = 8000;
/** UTF-8 uses up to 4 bytes per character; anything larger cannot fit the character limit. */
const MAX_FILE_BYTES = CONTEXT_LIMITS.maxCharsPerFile * 4;

/**
 * Reads one user-selected file as UTF-8 text, entirely in the browser. Only
 * files the user explicitly picked or dropped are ever read; there is no
 * folder or repository access. Rejects unsupported types, binary content,
 * invalid UTF-8, and files over the per-file limit, with a reason.
 */
export async function readContextFile(
  file: File,
): Promise<{ ok: true; path: string; content: string } | { ok: false; rejected: RejectedFile }> {
  const reject = (reason: string) => ({
    ok: false as const,
    rejected: { name: file.name, reason },
  });
  const path = normalizeContextPath(file.name);
  const problem = contextPathProblem(path);
  if (problem) return reject(problem);
  if (file.size > MAX_FILE_BYTES) {
    return reject(`Larger than ${formatNumber(CONTEXT_LIMITS.maxCharsPerFile)} characters`);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return reject('Binary file');
  let content: string;
  try {
    content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return reject('Not valid UTF-8 text');
  }
  if (looksBinary(content)) return reject('Binary file');
  if (content.length > CONTEXT_LIMITS.maxCharsPerFile) {
    return reject(`Larger than ${formatNumber(CONTEXT_LIMITS.maxCharsPerFile)} characters`);
  }
  return { ok: true, path, content };
}

/** Problems with one entry, given all entries and the changed file's name. */
export function entryProblems(
  entry: ContextFileEntry,
  entries: readonly ContextFileEntry[],
  changedFileName: string,
): string[] {
  const problems: string[] = [];
  const path = normalizeContextPath(entry.path);
  const pathProblem = contextPathProblem(path);
  if (pathProblem) problems.push(pathProblem);
  const key = path.toLowerCase();
  const firstWithPath = entries.find(
    (other) => normalizeContextPath(other.path).toLowerCase() === key,
  );
  if (path && firstWithPath && firstWithPath.id !== entry.id) {
    problems.push('Another related file has the same path');
  }
  if (path && key === normalizeContextPath(changedFileName).toLowerCase()) {
    problems.push('This is the changed file itself; it is already compared as Version A/B');
  }
  if (entry.content.length > CONTEXT_LIMITS.maxCharsPerFile) {
    problems.push(`Larger than ${formatNumber(CONTEXT_LIMITS.maxCharsPerFile)} characters`);
  }
  if (entry.content.trim() === '') problems.push('The file is empty');
  if (looksBinary(entry.content)) problems.push('Binary content is not supported');
  for (const finding of entry.secrets) {
    if (finding.confidence === 'high' || !entry.secretsAcknowledged) {
      problems.push(describeSecretFinding(finding));
    }
  }
  return problems;
}

export interface ContextValidation {
  problemsById: ReadonlyMap<string, string[]>;
  totalChars: number;
  tooManyFiles: boolean;
  tooLarge: boolean;
  isValid: boolean;
}

export function validateEntries(
  entries: readonly ContextFileEntry[],
  changedFileName: string,
): ContextValidation {
  const problemsById = new Map(
    entries.map((entry) => [entry.id, entryProblems(entry, entries, changedFileName)]),
  );
  const totalChars = entries.reduce((sum, entry) => sum + entry.content.length, 0);
  const tooManyFiles = entries.length > CONTEXT_LIMITS.maxFiles;
  const tooLarge = totalChars > CONTEXT_LIMITS.maxTotalChars;
  const isValid =
    !tooManyFiles && !tooLarge && [...problemsById.values()].every((list) => list.length === 0);
  return { problemsById, totalChars, tooManyFiles, tooLarge, isValid };
}

/** The `context` part of a review request (paths normalized, as the API expects). */
export function toContextFiles(entries: readonly ContextFileEntry[]): ContextFile[] {
  return entries.map((entry) => ({
    path: normalizeContextPath(entry.path),
    content: entry.content,
    ...(entry.secretsAcknowledged && possibleSecrets(entry).length > 0
      ? { acknowledgeSecretWarning: true }
      : {}),
  }));
}

export function isSameContext(
  a: readonly ContextFile[] | undefined,
  b: readonly ContextFile[] | undefined,
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return (
    left.length === right.length &&
    left.every(
      (file, i) =>
        file.path === right[i]?.path &&
        file.content === right[i]?.content &&
        file.acknowledgeSecretWarning === right[i]?.acknowledgeSecretWarning,
    )
  );
}

export interface FolderMerge {
  entries: ContextFileEntry[];
  /** Files not added, with the reason; never trimmed or partly added. */
  skipped: { path: string; reason: string }[];
}

/**
 * Appends files from the project folder to the related files. Duplicates, the
 * changed file, and anything over the limits are skipped and reported.
 * `changedPaths` are the changed file's names (Step 1 and its folder path).
 */
export function mergeFolderEntries(
  current: readonly ContextFileEntry[],
  added: readonly ContextFileEntry[],
  changedPaths: readonly string[],
): FolderMerge {
  const keys = new Set(current.map((entry) => entryKey(entry.path)));
  const changedKeys = new Set(changedPaths.map(entryKey).filter((key) => key !== ''));
  let chars = current.reduce((sum, entry) => sum + entry.content.length, 0);
  const accepted: ContextFileEntry[] = [];
  const skipped: { path: string; reason: string }[] = [];
  for (const entry of added) {
    const key = entryKey(entry.path);
    const reason = keys.has(key)
      ? 'Already in the review'
      : changedKeys.has(key)
        ? 'This is the changed file itself; it is already compared as Version A/B'
        : current.length + accepted.length >= CONTEXT_LIMITS.maxFiles
          ? `Limit of ${CONTEXT_LIMITS.maxFiles} files reached`
          : chars + entry.content.length > CONTEXT_LIMITS.maxTotalChars
            ? `Would exceed ${formatNumber(CONTEXT_LIMITS.maxTotalChars)} characters in total`
            : null;
    if (reason) {
      skipped.push({ path: entry.path, reason });
      continue;
    }
    keys.add(key);
    chars += entry.content.length;
    accepted.push(entry);
  }
  return { entries: [...current, ...accepted], skipped };
}

/** Whether two repository maps are the same (both absent counts as the same). */
export function isSameRepository(
  a: RepositoryMap | undefined | null,
  b: RepositoryMap | undefined | null,
): boolean {
  if (!a || !b) return !a && !b;
  return JSON.stringify(a) === JSON.stringify(b);
}
