import { collectDroppedFiles, directoryExclusion } from '@ai-code-reviewer/repo-scan';
import type {
  DirectoryEntryLike,
  DirectoryHandleLike,
  PathedFile,
} from '@ai-code-reviewer/repo-scan';

/**
 * Getting a folder the user chose, in whatever way the browser supports. The
 * page can only ever see a folder the user picked in the browser's own dialog
 * or dropped on the page; it never learns the folder's location on disk.
 *
 * - File System Access API (`showDirectoryPicker`, Chromium): folders are listed
 *   lazily, so `node_modules` and the like are never opened. Read-only; the
 *   permission is not stored and ends with the page.
 * - Folder input (`<input webkitdirectory>`): the browser lists every file up
 *   front (including `node_modules`); contents are still read only for files
 *   that pass the rules. Chrome shows an "upload" prompt although nothing is uploaded.
 * - Dropping a folder: a handle where available (Chromium), otherwise the
 *   entries API, which skips excluded folders while walking.
 */
export type FolderSource =
  | { kind: 'handle'; handle: DirectoryHandleLike }
  | { kind: 'files'; files: PathedFile[]; skippedDirectories: string[] };

type PickerWindow = Window & {
  showDirectoryPicker?: (options: { mode: 'read' }) => Promise<DirectoryHandleLike>;
};

type HandleItem = DataTransferItem & {
  getAsFileSystemHandle?: () => Promise<{ kind: string } | null>;
};

export const supportsDirectoryPicker = () =>
  typeof (window as PickerWindow).showDirectoryPicker === 'function';

export const supportsFolderInput = () =>
  typeof HTMLInputElement !== 'undefined' && 'webkitdirectory' in HTMLInputElement.prototype;

const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

/** Opens the browser's folder picker (read-only). `null` when the user cancels. */
export async function pickDirectory(): Promise<FolderSource | null> {
  const picker = (window as PickerWindow).showDirectoryPicker;
  if (!picker) return null;
  try {
    return { kind: 'handle', handle: await picker.call(window, { mode: 'read' }) };
  } catch (error) {
    if (isAbort(error)) return null;
    throw error;
  }
}

/** Files chosen with `<input webkitdirectory>`. */
export function fromFolderInput(files: FileList | readonly File[]): FolderSource | null {
  const list = [...files];
  if (list.length === 0) return null;
  return {
    kind: 'files',
    files: list.map((file) => ({ path: file.webkitRelativePath || file.name, file })),
    skippedDirectories: [],
  };
}

const skipDirectory = (name: string) => directoryExclusion(name) !== null;

/**
 * A folder dropped on the page, or `null` when the drop was not a single
 * folder. Must be called synchronously in the `drop` handler: browsers clear
 * the dropped items once the event returns.
 */
export function folderFromDrop(
  dataTransfer: DataTransfer,
): { error: string } | Promise<FolderSource | { error: string }> {
  const items = [...dataTransfer.items].filter((item) => item.kind === 'file');
  if (items.length !== 1) return { error: 'Drop a single folder.' };
  const item = items[0] as HandleItem;
  // Both calls must happen now, before the event returns.
  const handlePromise = item.getAsFileSystemHandle?.();
  const entry = item.webkitGetAsEntry();
  const notFolder = { error: 'That is a file, not a folder. Drop a project folder.' };

  return (async () => {
    if (handlePromise) {
      const handle = await handlePromise;
      if (handle?.kind === 'directory') {
        return { kind: 'handle', handle: handle as unknown as DirectoryHandleLike } as const;
      }
      if (handle) return notFolder;
    }
    if (!entry?.isDirectory) return notFolder;
    const dropped = await collectDroppedFiles(
      entry as unknown as DirectoryEntryLike,
      skipDirectory,
    );
    return { kind: 'files', ...dropped } as const;
  })();
}
