import type {
  DirectoryEntryLike,
  DirectoryHandleLike,
  FileEntryLike,
  FileHandleLike,
  PathedFile,
  ScanFile,
} from './sources.js';

/** A folder for tests: nested objects are folders, strings or bytes are files. */
export interface FakeTree {
  [name: string]: string | Uint8Array | FakeTree;
}

/** Records what a scan touched, so tests can prove excluded items were never read or opened. */
export interface Access {
  read: string[];
  opened: string[];
}

export function fakeFile(
  content: string | Uint8Array,
  path: string,
  access: Access,
  lastModified = 1,
): ScanFile {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  return {
    size: bytes.byteLength,
    lastModified,
    arrayBuffer: () => {
      access.read.push(path);
      return Promise.resolve(bytes.slice().buffer);
    },
  };
}

/** Mimics `showDirectoryPicker()` handles: folders are listed only when iterated. */
export function fakeHandle(
  name: string,
  tree: FakeTree,
  access: Access,
  prefix = '',
): DirectoryHandleLike {
  return {
    kind: 'directory',
    name,
    async *values() {
      access.opened.push(prefix || '.');
      for (const [childName, value] of Object.entries(tree)) {
        const path = prefix ? `${prefix}/${childName}` : childName;
        if (typeof value === 'string' || value instanceof Uint8Array) {
          const handle: FileHandleLike = {
            kind: 'file',
            name: childName,
            getFile: () => Promise.resolve(fakeFile(value, path, access)),
          };
          yield handle;
        } else {
          yield fakeHandle(childName, value, access, path);
        }
        await Promise.resolve();
      }
    },
  };
}

/** Mimics `<input webkitdirectory>`: every file is listed up front, with the root folder's name. */
export function fakePathList(rootName: string, tree: FakeTree, access: Access): PathedFile[] {
  const out: PathedFile[] = [];
  const walk = (node: FakeTree, prefix: string) => {
    for (const [name, value] of Object.entries(node)) {
      const path = prefix ? `${prefix}/${name}` : name;
      if (typeof value === 'string' || value instanceof Uint8Array) {
        out.push({ path: `${rootName}/${path}`, file: fakeFile(value, path, access) });
      } else walk(value, path);
    }
  };
  walk(tree, '');
  return out;
}

/** Mimics a dropped folder's `FileSystemDirectoryEntry`, returning at most `batch` entries per `readEntries` call. */
export function fakeDirectoryEntry(
  name: string,
  tree: FakeTree,
  access: Access,
  batch = 100,
  prefix = '',
): DirectoryEntryLike {
  return {
    isFile: false,
    isDirectory: true,
    name,
    createReader() {
      access.opened.push(prefix || '.');
      const children = Object.entries(tree).map(
        ([childName, value]): FileEntryLike | DirectoryEntryLike => {
          const path = prefix ? `${prefix}/${childName}` : childName;
          if (typeof value === 'string' || value instanceof Uint8Array) {
            return {
              isFile: true,
              isDirectory: false,
              name: childName,
              file: (success) => {
                success(fakeFile(value, path, access));
              },
            };
          }
          return fakeDirectoryEntry(childName, value, access, batch, path);
        },
      );
      let offset = 0;
      return {
        readEntries(success) {
          const next = children.slice(offset, offset + batch);
          offset += next.length;
          setTimeout(() => {
            success(next);
          }, 0);
        },
      };
    },
  };
}

export const newAccess = (): Access => ({ read: [], opened: [] });
