import type { ScanEntry, ScanFile, ScanRoot } from '../sources.js';

/** Random access to the selected folder by relative path, with cached listings. */
export interface PathReader {
  /** Children of a folder ('' is the root), or null when it does not exist. */
  list(path: string): Promise<ReadonlyMap<string, ScanEntry> | null>;
  file(path: string): Promise<ScanFile | null>;
}

const split = (path: string) => path.split('/').filter((segment) => segment !== '');

/**
 * A `PathReader` over the folder the user selected (any of the three folder
 * methods). Each folder is listed at most once.
 */
export function pathReaderFromRoot(root: ScanRoot): PathReader {
  const listings = new Map<string, Promise<ReadonlyMap<string, ScanEntry> | null>>();
  const listEntries = async (entries: AsyncIterable<ScanEntry>) => {
    const children = new Map<string, ScanEntry>();
    for await (const entry of entries) children.set(entry.name, entry);
    return children;
  };
  const list = (path: string): Promise<ReadonlyMap<string, ScanEntry> | null> => {
    const key = split(path).join('/');
    const cached = listings.get(key);
    if (cached) return cached;
    const segments = split(key);
    const listing =
      segments.length === 0
        ? listEntries(root.entries())
        : list(segments.slice(0, -1).join('/')).then((parent) => {
            const entry = parent?.get(segments[segments.length - 1] ?? '');
            return entry?.kind === 'directory' ? listEntries(entry.entries()) : null;
          });
    listings.set(key, listing);
    return listing;
  };
  return {
    list,
    async file(path) {
      const segments = split(path);
      const parent = await list(segments.slice(0, -1).join('/'));
      const entry = parent?.get(segments[segments.length - 1] ?? '');
      return entry?.kind === 'file' ? entry.file() : null;
    },
  };
}

const fsError = (code: string, path: string) =>
  Object.assign(new Error(`${code}: ${path}`), { code });

/**
 * A read-only file system for isomorphic-git over the selected folder. Only
 * paths that `allow` accepts can be seen at all: the `.git` folder, and the
 * working files the scan found analyzable. Everything else (excluded files,
 * secrets, ignored files) does not exist as far as Git reading is concerned.
 * Every write fails.
 */
export function createGitFs(reader: PathReader, allow: (path: string) => boolean) {
  const clean = (path: string) => split(path).join('/');
  const allowedDirectory = (path: string) => path === '' || path === '.git' || allow(`${path}/`);
  const readOnly = (path: unknown) => Promise.reject(fsError('EROFS', String(path)));

  const statOf = async (raw: string) => {
    const path = clean(raw);
    if (allowedDirectory(path) && (await reader.list(path)) !== null) {
      return { kind: 'directory' as const, size: 0, mtimeMs: 0 };
    }
    if (!allow(path)) throw fsError('ENOENT', raw);
    const file = await reader.file(path);
    if (!file) throw fsError('ENOENT', raw);
    return { kind: 'file' as const, size: file.size, mtimeMs: file.lastModified ?? 0 };
  };
  const toStats = (stat: Awaited<ReturnType<typeof statOf>>) => ({
    type: stat.kind === 'file' ? 'file' : 'dir',
    mode: stat.kind === 'file' ? 0o100644 : 0o40000,
    size: stat.size,
    ino: 0,
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.mtimeMs,
    uid: 1,
    gid: 1,
    dev: 1,
    isFile: () => stat.kind === 'file',
    isDirectory: () => stat.kind === 'directory',
    isSymbolicLink: () => false,
  });

  const promises = {
    async readFile(raw: string, options?: { encoding?: string } | string) {
      const path = clean(raw);
      if (!allow(path)) throw fsError('ENOENT', raw);
      const file = await reader.file(path);
      if (!file) throw fsError('ENOENT', raw);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const encoding = typeof options === 'string' ? options : options?.encoding;
      return encoding ? new TextDecoder().decode(bytes) : bytes;
    },
    async readdir(raw: string) {
      const path = clean(raw);
      if (!allowedDirectory(path)) throw fsError('ENOENT', raw);
      const children = await reader.list(path);
      if (!children) throw fsError('ENOENT', raw);
      return [...children.values()]
        .filter((entry) => {
          const child = path ? `${path}/${entry.name}` : entry.name;
          return entry.kind === 'directory' ? allowedDirectory(child) : allow(child);
        })
        .map((entry) => entry.name);
    },
    stat: async (path: string) => toStats(await statOf(path)),
    lstat: async (path: string) => toStats(await statOf(path)),
    readlink: (path: string) => Promise.reject(fsError('ENOENT', path)),
    writeFile: readOnly,
    mkdir: readOnly,
    rmdir: readOnly,
    unlink: readOnly,
    symlink: readOnly,
    chmod: readOnly,
  };
  return { promises, ...promises };
}
