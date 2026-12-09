/**
 * One interface over the three ways a browser can give us a folder the user
 * selected. Types are structural, so real browser objects fit and tests can
 * use plain fakes. Nothing here can reach a folder the user did not pick.
 */

/** A file whose contents are read only when `arrayBuffer()` is called. */
export interface ScanFile {
  size: number;
  lastModified?: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type ScanEntry =
  | { kind: 'file'; name: string; file(): Promise<ScanFile> }
  | { kind: 'directory'; name: string; entries(): AsyncIterable<ScanEntry> };

/** The folder the user selected. Paths in results are relative to it. */
export interface ScanRoot {
  name: string;
  entries(): AsyncIterable<ScanEntry>;
}

// ---- File System Access API (Chrome, Edge, Opera): showDirectoryPicker() ----

export interface FileHandleLike {
  kind: 'file';
  name: string;
  getFile(): Promise<ScanFile>;
}

export interface DirectoryHandleLike {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<FileHandleLike | DirectoryHandleLike>;
}

function handleEntries(handle: DirectoryHandleLike): AsyncIterable<ScanEntry> {
  return {
    async *[Symbol.asyncIterator]() {
      for await (const child of handle.values()) {
        if (child.kind === 'file') {
          yield { kind: 'file', name: child.name, file: () => child.getFile() };
        } else {
          yield { kind: 'directory', name: child.name, entries: () => handleEntries(child) };
        }
      }
    },
  };
}

/** Folders are listed lazily, so excluded folders are never opened. */
export function fromDirectoryHandle(handle: DirectoryHandleLike): ScanRoot {
  return { name: handle.name, entries: () => handleEntries(handle) };
}

// ---- Files with relative paths: <input webkitdirectory>, or a dropped folder walked first ----

export interface PathedFile {
  /** Relative path including the selected folder's name, e.g. `my-app/src/a.ts`. */
  path: string;
  file: ScanFile;
}

interface VirtualDirectory {
  directories: Map<string, VirtualDirectory>;
  files: Map<string, ScanFile>;
}

const emptyDirectory = (): VirtualDirectory => ({ directories: new Map(), files: new Map() });

function virtualEntries(directory: VirtualDirectory): AsyncIterable<ScanEntry> {
  const entries: ScanEntry[] = [
    ...[...directory.files].map(([name, file]): ScanEntry => ({
      kind: 'file',
      name,
      file: () => Promise.resolve(file),
    })),
    ...[...directory.directories].map(([name, child]): ScanEntry => ({
      kind: 'directory',
      name,
      entries: () => virtualEntries(child),
    })),
  ];
  return {
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next: () =>
          Promise.resolve(
            index < entries.length
              ? { done: false as const, value: entries[index++] as ScanEntry }
              : { done: true as const, value: undefined },
          ),
      };
    },
  };
}

/**
 * The browser has already listed every file (for `webkitdirectory`, including
 * everything inside `node_modules`); this rebuilds the folder structure so the
 * same exclusion and `.gitignore` rules apply. File contents are still read
 * only for files that pass the rules.
 */
export function fromPathList(
  items: Iterable<PathedFile>,
  /** Folders skipped while collecting (e.g. a dropped `node_modules`), so they are still reported. */
  skippedDirectories: Iterable<string> = [],
): ScanRoot {
  const root = emptyDirectory();
  let rootName = '';
  const add = (path: string, file: ScanFile | null) => {
    const segments = path.split('/').filter((segment) => segment !== '' && segment !== '.');
    if (segments.some((segment) => segment === '..')) return;
    if (segments.length > 1) {
      rootName ||= segments[0] ?? '';
      segments.shift();
    }
    let directory = root;
    for (const segment of segments.slice(0, -1)) {
      let next = directory.directories.get(segment);
      if (!next) {
        next = emptyDirectory();
        directory.directories.set(segment, next);
      }
      directory = next;
    }
    const name = segments[segments.length - 1];
    if (!name) return;
    if (file) directory.files.set(name, file);
    else if (!directory.directories.has(name)) directory.directories.set(name, emptyDirectory());
  };
  for (const { path, file } of items) add(path, file);
  for (const path of skippedDirectories) add(path, null);
  return { name: rootName || 'Selected folder', entries: () => virtualEntries(root) };
}

// ---- Drag and drop in browsers without handles: File and Directory Entries API ----

export interface FileEntryLike {
  isFile: true;
  isDirectory: false;
  name: string;
  file(success: (file: ScanFile) => void, failure?: (error: unknown) => void): void;
}

export interface DirectoryEntryLike {
  isFile: false;
  isDirectory: true;
  name: string;
  createReader(): {
    readEntries(
      success: (entries: (FileEntryLike | DirectoryEntryLike)[]) => void,
      failure?: (error: unknown) => void,
    ): void;
  };
}

export interface DroppedFolder {
  files: PathedFile[];
  /** Paths (with the folder's name) of folders that were not walked. */
  skippedDirectories: string[];
}

/**
 * Walks a dropped folder and returns its files with relative paths. Folders a
 * `shouldSkip` check rejects (e.g. `node_modules`) are not walked at all;
 * pass both lists to `fromPathList` so they are still reported.
 * `readEntries` returns at most 100 entries per call in Chrome, so it is
 * called until it returns none.
 */
export async function collectDroppedFiles(
  root: DirectoryEntryLike,
  shouldSkip: (directoryName: string) => boolean,
  signal?: AbortSignal,
): Promise<DroppedFolder> {
  const out: PathedFile[] = [];
  const skippedDirectories: string[] = [];
  const readAll = async (directory: DirectoryEntryLike) => {
    const reader = directory.createReader();
    const all: (FileEntryLike | DirectoryEntryLike)[] = [];
    for (;;) {
      const batch = await new Promise<(FileEntryLike | DirectoryEntryLike)[]>((resolve, reject) => {
        reader.readEntries(resolve, reject);
      });
      if (batch.length === 0) return all;
      all.push(...batch);
    }
  };
  const walk = async (directory: DirectoryEntryLike, prefix: string) => {
    for (const entry of await readAll(directory)) {
      signal?.throwIfAborted();
      const path = `${prefix}/${entry.name}`;
      if (entry.isDirectory) {
        if (shouldSkip(entry.name)) skippedDirectories.push(path);
        else await walk(entry, path);
      } else {
        const file = await new Promise<ScanFile>((resolve, reject) => {
          entry.file(resolve, reject);
        });
        out.push({ path, file });
      }
    }
  };
  await walk(root, root.name);
  return { files: out, skippedDirectories };
}
