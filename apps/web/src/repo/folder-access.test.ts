import { describe, expect, it } from 'vitest';
import { folderFromDrop } from './folder-access';

/**
 * Dropping a folder (Stage 8.12). Browsers do not let tests put a real folder
 * into a drop event, so the entries are faked here; end-to-end tests cover the
 * drops a browser can produce (files) in all three engines.
 */

type Entry = FileEntry | DirEntry;
interface FileEntry {
  isFile: true;
  isDirectory: false;
  name: string;
  file: (success: (file: File) => void) => void;
}
interface DirEntry {
  isFile: false;
  isDirectory: true;
  name: string;
  createReader: () => { readEntries: (success: (entries: Entry[]) => void) => void };
}

const fileEntry = (name: string, text = 'x'): FileEntry => ({
  isFile: true,
  isDirectory: false,
  name,
  file: (success) => {
    success(new File([text], name));
  },
});

const dirEntry = (name: string, children: Entry[]): DirEntry => ({
  isFile: false,
  isDirectory: true,
  name,
  createReader: () => {
    let read = false;
    return {
      readEntries: (success) => {
        success(read ? [] : children);
        read = true;
      },
    };
  },
});

function dataTransfer(
  items: { entry: Entry | null; handle?: { kind: string } | null; kind?: string }[],
) {
  return {
    items: items.map(({ entry, handle, kind = 'file' }) => ({
      kind,
      webkitGetAsEntry: () => entry,
      ...(handle === undefined ? {} : { getAsFileSystemHandle: () => Promise.resolve(handle) }),
    })),
  } as unknown as DataTransfer;
}

describe('folderFromDrop', () => {
  it('accepts exactly one dropped item', () => {
    expect(folderFromDrop(dataTransfer([]))).toEqual({ error: 'Drop a single folder.' });
    expect(
      folderFromDrop(dataTransfer([{ entry: fileEntry('a.ts') }, { entry: fileEntry('b.ts') }])),
    ).toEqual({ error: 'Drop a single folder.' });
    // Dragged text is not a file.
    expect(folderFromDrop(dataTransfer([{ entry: null, kind: 'string' }]))).toEqual({
      error: 'Drop a single folder.',
    });
  });

  it('explains when a file is dropped instead of a folder', async () => {
    const notFolder = { error: 'That is a file, not a folder. Drop a project folder.' };
    await expect(folderFromDrop(dataTransfer([{ entry: fileEntry('a.ts') }]))).resolves.toEqual(
      notFolder,
    );
    await expect(
      folderFromDrop(dataTransfer([{ entry: fileEntry('a.ts'), handle: { kind: 'file' } }])),
    ).resolves.toEqual(notFolder);
  });

  it('prefers a directory handle where the browser offers one (Chromium)', async () => {
    const handle = { kind: 'directory', name: 'shop' };
    await expect(
      folderFromDrop(dataTransfer([{ entry: dirEntry('shop', []), handle }])),
    ).resolves.toEqual({ kind: 'handle', handle });
  });

  it('walks the entries otherwise, skipping excluded folders without opening them', async () => {
    const opened: string[] = [];
    const watched = (entry: DirEntry): DirEntry => ({
      ...entry,
      createReader: () => {
        opened.push(entry.name);
        return entry.createReader();
      },
    });
    const root = dirEntry('shop', [
      dirEntry('src', [fileEntry('cart.ts'), fileEntry('price.ts')]),
      watched(dirEntry('node_modules', [fileEntry('huge.js')])),
      fileEntry('package.json'),
    ]);
    const source = await folderFromDrop(dataTransfer([{ entry: root, handle: null }]));
    if (!('kind' in source) || source.kind !== 'files') throw new Error('expected files');
    expect(source.files.map((file) => file.path).sort()).toEqual([
      'shop/package.json',
      'shop/src/cart.ts',
      'shop/src/price.ts',
    ]);
    expect(source.skippedDirectories).toEqual(['shop/node_modules']);
    expect(opened).toEqual([]);
  });
});
