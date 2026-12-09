import { detectSecrets, looksBinary } from '@ai-code-reviewer/shared';
import type { SecretFinding } from '@ai-code-reviewer/shared';
import * as git from 'isomorphic-git';
import { directoryExclusion, fileExclusion } from '../rules.js';
import type { ExclusionReason } from '../rules.js';
import type { ScanResult } from '../scan.js';
import type { ScanFile } from '../sources.js';
import { createGitFs } from './git-fs.js';
import type { PathReader } from './git-fs.js';

/** Limits for reading Git data in the browser. */
export const GIT_LIMITS = {
  /** Commits listed per history request. */
  maxLog: 50,
  branches: 200,
  /** Changed paths listed between two versions. */
  maxChanges: 2_000,
  /** Packfiles are read into memory, so very large ones are refused. */
  maxPackBytes: 300 * 1024 * 1024,
  /** Bytes per file version loaded into Step 1. */
  maxFileBytes: 512 * 1024,
} as const;

export interface GitInfo {
  /** Current branch, or null when HEAD is detached. */
  branch: string | null;
  head: string;
  branches: string[];
  tags: string[];
}

export interface GitCommit {
  oid: string;
  /** First line of the message. */
  subject: string;
  author: string;
  /** Seconds since the epoch. */
  timestamp: number;
}

/** A version to compare: a commit, branch, or tag, or the files in the folder now. */
export type GitVersion = { kind: 'ref'; ref: string } | { kind: 'working' };

export type GitChangeStatus = 'added' | 'modified' | 'deleted';

export interface GitChange {
  path: string;
  status: GitChangeStatus;
}

export interface GitChanges {
  changes: GitChange[];
  /**
   * Changed files that are excluded by default (secrets, binaries, …), found by
   * comparing object ids only: never read or listed. Excluded folders such as
   * `node_modules/` are skipped entirely. Always 0 against the working folder,
   * whose excluded files are never looked at.
   */
  excluded: number;
  truncated: boolean;
}

export type GitFileResult =
  | {
      ok: true;
      path: string;
      original: string;
      modified: string;
      /** Possible secrets in either version; the user is told before reviewing. */
      secrets: SecretFinding[];
    }
  | { ok: false; path: string; reason: string };

export type GitOpenResult =
  | { kind: 'none' }
  | { kind: 'unsupported'; reason: string }
  | { kind: 'ok'; repository: GitRepository };

export interface WorkingFiles {
  /** Analyzable files from the scan; nothing else in the working folder is ever read. */
  has(path: string): boolean;
  paths(): Iterable<string>;
  file(path: string): Promise<ScanFile | null>;
}

export interface GitRepository {
  info(): Promise<GitInfo>;
  log(ref: string, depth?: number): Promise<GitCommit[]>;
  changes(base: string, target: GitVersion): Promise<GitChanges>;
  readVersions(path: string, base: string, target: GitVersion): Promise<GitFileResult>;
}

const DIR = '/';

async function sha1Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The object id Git gives `content` as a blob. */
async function blobOid(content: Uint8Array): Promise<string> {
  const header = new TextEncoder().encode(`blob ${content.byteLength}\0`);
  const object = new Uint8Array(header.byteLength + content.byteLength);
  object.set(header, 0);
  object.set(content, header.byteLength);
  return sha1Hex(object);
}

/** Why a path from Git history must never be read, or null. */
function exclusionOf(path: string): ExclusionReason | null {
  const segments = path.split('/');
  for (const segment of segments.slice(0, -1)) {
    const reason = directoryExclusion(segment);
    if (reason) return reason;
  }
  return fileExclusion(path);
}

const decoder = new TextDecoder('utf-8', { fatal: true });

function decode(bytes: Uint8Array): string | null {
  try {
    const text = decoder.decode(bytes);
    return looksBinary(text) ? null : text;
  } catch {
    return null;
  }
}

const isNotFound = (error: unknown) =>
  error instanceof Error && (error as { code?: string }).code === 'NotFoundError';

/**
 * Opens the Git repository in the selected folder, read-only. Only `.git` and
 * the analyzable working files can be read (ADR-047); nothing is written.
 */
export async function openGitRepository(
  reader: PathReader,
  working: WorkingFiles,
): Promise<GitOpenResult> {
  const root = await reader.list('');
  const dotGit = root?.get('.git');
  if (!dotGit) return { kind: 'none' };
  if (dotGit.kind === 'file') {
    return {
      kind: 'unsupported',
      reason:
        'This folder is a Git worktree or submodule (its .git is a file). Select the main repository folder instead.',
    };
  }
  const packs = await reader.list('.git/objects/pack');
  let packBytes = 0;
  for (const [name, entry] of packs ?? []) {
    if (entry.kind === 'file' && name.endsWith('.pack')) packBytes += (await entry.file()).size;
  }
  if (packBytes > GIT_LIMITS.maxPackBytes) {
    return {
      kind: 'unsupported',
      reason: `This repository's history is too large to read in the browser (${Math.round(packBytes / 1024 / 1024)} MB of packed objects; the limit is ${GIT_LIMITS.maxPackBytes / 1024 / 1024} MB).`,
    };
  }

  const workingDirectories = new Set<string>();
  for (const path of working.paths()) {
    const segments = path.split('/');
    for (let i = 1; i < segments.length; i++)
      workingDirectories.add(segments.slice(0, i).join('/'));
  }
  const allow = (path: string) =>
    path === '.git' ||
    path.startsWith('.git/') ||
    (path.endsWith('/') ? workingDirectories.has(path.slice(0, -1)) : working.has(path));
  const fs = createGitFs(reader, allow);
  const cache = {};

  const resolve = (ref: string) =>
    git
      .resolveRef({ fs, dir: DIR, ref })
      .catch(() => git.expandOid({ fs, dir: DIR, oid: ref, cache }));

  /** Path → blob id of a commit's tree, skipping excluded folders without reading them. */
  async function treeBlobs(
    ref: string,
  ): Promise<{ blobs: Map<string, string>; excluded: Map<string, string> }> {
    const oid = await resolve(ref);
    const blobs = new Map<string, string>();
    const excluded = new Map<string, string>();
    await git.walk({
      fs,
      dir: DIR,
      cache,
      trees: [git.TREE({ ref: oid })],
      map: async (path, [entry]) => {
        if (path === '.' || !entry) return true;
        const type = await entry.type();
        const name = path.slice(path.lastIndexOf('/') + 1);
        if (type === 'tree') {
          if (directoryExclusion(name)) return null;
          return true;
        }
        if (type !== 'blob') return null;
        (exclusionOf(path) ? excluded : blobs).set(path, await entry.oid());
        return true;
      },
    });
    return { blobs, excluded };
  }

  /** Working files with a lazy blob id each: contents are read only when compared. */
  function workingBlobs(): Map<string, () => Promise<string | null>> {
    const result = new Map<string, () => Promise<string | null>>();
    for (const path of working.paths()) {
      result.set(path, async () => {
        const file = await working.file(path);
        return file ? blobOid(new Uint8Array(await file.arrayBuffer())) : null;
      });
    }
    return result;
  }

  async function readAt(version: GitVersion, path: string): Promise<Uint8Array | null> {
    if (version.kind === 'working') {
      if (!working.has(path)) return null;
      const file = await working.file(path);
      return file ? new Uint8Array(await file.arrayBuffer()) : null;
    }
    try {
      const oid = await resolve(version.ref);
      const { blob } = await git.readBlob({ fs, dir: DIR, oid, filepath: path, cache });
      return blob;
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  const repository: GitRepository = {
    async info() {
      const [branch, head, branches, tags] = await Promise.all([
        git.currentBranch({ fs, dir: DIR }).then((name) => name ?? null),
        git.resolveRef({ fs, dir: DIR, ref: 'HEAD' }),
        git.listBranches({ fs, dir: DIR }),
        git.listTags({ fs, dir: DIR }),
      ]);
      return {
        branch,
        head,
        branches: branches.slice(0, GIT_LIMITS.branches),
        tags: tags.slice(0, GIT_LIMITS.branches),
      };
    },

    async log(ref, depth = GIT_LIMITS.maxLog) {
      const entries = await git.log({
        fs,
        dir: DIR,
        ref: await resolve(ref),
        depth: Math.min(depth, GIT_LIMITS.maxLog),
        cache,
      });
      return entries.map(({ oid, commit }) => ({
        oid,
        subject: (commit.message.split('\n')[0] ?? '').slice(0, 200),
        author: commit.author.name,
        timestamp: commit.author.timestamp,
      }));
    },

    async changes(base, target) {
      const before = await treeBlobs(base);
      const changes: GitChange[] = [];
      let excluded = 0;
      if (target.kind === 'ref') {
        const after = await treeBlobs(target.ref);
        for (const path of new Set([...before.excluded.keys(), ...after.excluded.keys()])) {
          if (before.excluded.get(path) !== after.excluded.get(path)) excluded++;
        }
        for (const [path, oid] of after.blobs) {
          const old = before.blobs.get(path);
          if (old === undefined) changes.push({ path, status: 'added' });
          else if (old !== oid) changes.push({ path, status: 'modified' });
        }
        for (const path of before.blobs.keys()) {
          if (!after.blobs.has(path)) changes.push({ path, status: 'deleted' });
        }
      } else {
        const now = workingBlobs();
        for (const [path, hash] of now) {
          const old = before.blobs.get(path);
          if (old === undefined) changes.push({ path, status: 'added' });
          else if ((await hash()) !== old) changes.push({ path, status: 'modified' });
        }
        // Not analyzable now (ignored, too large, binary) is not the same as deleted: only a
        // file missing from the folder listing is deleted. Listing reads no contents.
        for (const path of before.blobs.keys()) {
          if (!now.has(path) && (await reader.file(path)) === null) {
            changes.push({ path, status: 'deleted' });
          }
        }
      }
      changes.sort((a, b) => a.path.localeCompare(b.path));
      return {
        changes: changes.slice(0, GIT_LIMITS.maxChanges),
        excluded,
        truncated: changes.length > GIT_LIMITS.maxChanges,
      };
    },

    async readVersions(path, base, target) {
      if (exclusionOf(path)) {
        return {
          ok: false,
          path,
          reason: 'Excluded by default (for example secrets or binaries); never read.',
        };
      }
      const [before, after] = await Promise.all([
        readAt({ kind: 'ref', ref: base }, path),
        readAt(target, path),
      ]);
      if (before === null && after === null) {
        return { ok: false, path, reason: 'Not found in either version.' };
      }
      if (
        (before?.byteLength ?? 0) > GIT_LIMITS.maxFileBytes ||
        (after?.byteLength ?? 0) > GIT_LIMITS.maxFileBytes
      ) {
        return { ok: false, path, reason: `Larger than ${GIT_LIMITS.maxFileBytes / 1024} KB.` };
      }
      const original = before === null ? '' : decode(before);
      const modified = after === null ? '' : decode(after);
      if (original === null || modified === null) {
        return { ok: false, path, reason: 'Not UTF-8 text (binary or another encoding).' };
      }
      const secrets = [...detectSecrets(original), ...detectSecrets(modified)];
      const blocked = secrets.find((finding) => finding.confidence === 'high');
      if (blocked) {
        return {
          ok: false,
          path,
          reason: `Contains ${blocked.label}: it can never be sent, so it is not loaded.`,
        };
      }
      return { ok: true, path, original, modified, secrets };
    },
  };
  return { kind: 'ok', repository };
}

/** The scan's analyzable files as the working files Git may read. */
export function workingFilesFromScan(result: ScanResult, reader: PathReader): WorkingFiles {
  const paths = new Set(result.files.map((file) => file.path));
  return {
    has: (path) => paths.has(path),
    paths: () => paths,
    file: (path) => (paths.has(path) ? reader.file(path) : Promise.resolve(null)),
  };
}
