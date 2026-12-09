import type { DirectoryHandleLike, FileHandleLike } from '@ai-code-reviewer/repo-scan';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { FolderScanner } from './repo/scan-protocol';

// jsdom has no Web Workers: run the same scanner on the main thread.
vi.mock('./repo/worker-scanner', async () => {
  const { fromDirectoryHandle, fromPathList, scanFolder } =
    await import('@ai-code-reviewer/repo-scan');
  const workerScanner: FolderScanner = {
    scan(source, onProgress) {
      const controller = new AbortController();
      const root =
        source.kind === 'handle'
          ? fromDirectoryHandle(source.handle)
          : fromPathList(source.files, source.skippedDirectories);
      const session = scanFolder(root, { signal: controller.signal, onProgress });
      return {
        result: session.then((scanned) => scanned.result),
        read: async (paths) => {
          const scanned = await session;
          if (controller.signal.aborted) throw new DOMException('Released', 'AbortError');
          return Promise.all(paths.map((path) => scanned.readFile(path)));
        },
        // Not a Git repository (Git is covered by App.git.test.tsx).
        git: () => Promise.resolve({ kind: 'none' } as never),
        cancel: () => {
          controller.abort();
        },
      };
    },
  };
  return { workerScanner };
});

// Fake credential, assembled at runtime so no literal token exists in the repository.
const PRIVATE_KEY = [
  '-----BEGIN ',
  'EC PRIVATE',
  ' KEY-----\nabc\n-----END EC PRIVATE KEY-----',
].join('');

type Tree = { [name: string]: string | Tree };

const PROJECT: Tree = {
  '.gitignore': 'tmp/\n',
  '.env': 'SECRET=1',
  'package.json': '{"name":"shop"}',
  src: {
    'cart.ts': "import { price } from './price';\nexport const total = price(1);\n",
    'price.ts': 'export const price = (n: number) => n * 2;\n',
    'db.ts': 'const password = "hunter2hunter2";\n',
    'deploy.ts': `export const key = \`${PRIVATE_KEY}\`;\n`,
  },
  tmp: { 'scratch.ts': 'x' },
  node_modules: { lib: { 'index.js': 'module.exports = 1;' } },
};

/** Records every file read and folder opened, like a real directory handle would allow. */
function fakeHandle(name: string, tree: Tree, log: string[], prefix = ''): DirectoryHandleLike {
  return {
    kind: 'directory',
    name,
    async *values() {
      log.push(`open ${prefix || '.'}`);
      for (const [child, value] of Object.entries(tree)) {
        const path = prefix ? `${prefix}/${child}` : child;
        await Promise.resolve();
        if (typeof value === 'string') {
          const handle: FileHandleLike = {
            kind: 'file',
            name: child,
            getFile: () => {
              const bytes = new TextEncoder().encode(value);
              return Promise.resolve({
                size: bytes.byteLength,
                lastModified: 1,
                arrayBuffer: () => {
                  log.push(`read ${path}`);
                  return Promise.resolve(bytes.buffer);
                },
              });
            },
          };
          yield handle;
        } else yield fakeHandle(child, value, log, path);
      }
    },
  };
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

function mockFetch() {
  const fetchMock = vi.fn((_input: RequestInfo | URL) =>
    Promise.resolve(
      json({
        status: 'ok',
        service: 'api',
        uptimeSeconds: 1,
        timestamp: '2026-01-01T00:00:00.000Z',
      }),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
  const urls = () =>
    fetchMock.mock.calls.map(([input]) =>
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
  return { urls };
}

const contextRegion = () => screen.getByRole('region', { name: /Related files/ });

async function openFolderMode(user: ReturnType<typeof userEvent.setup>) {
  render(<App />);
  await user.click(
    within(contextRegion()).getByRole('button', { name: 'Project folder (preview)' }),
  );
}

describe('project folder mode (Stage 4.1: scan preview)', () => {
  beforeEach(() => {
    // jsdom lacks webkitdirectory; every supported desktop browser has it.
    Object.defineProperty(HTMLInputElement.prototype, 'webkitdirectory', {
      configurable: true,
      value: false,
      writable: true,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLInputElement.prototype, 'webkitdirectory');
    Reflect.deleteProperty(window, 'showDirectoryPicker');
  });

  it('is optional: manual mode stays the default and keeps working', async () => {
    mockFetch();
    const user = userEvent.setup();
    render(<App />);
    expect(screen.getByRole('button', { name: 'Add files manually' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Add files' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Select folder' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Project folder (preview)' }));
    expect(await screen.findByRole('button', { name: 'Select folder' })).toBeInTheDocument();
    expect(screen.getByText(/Nothing is uploaded/)).toBeInTheDocument();
    expect(
      screen.getByText(
        /Only the files you add to the review, plus a map of related file paths \(no contents; you can turn it off\), are sent/,
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add files manually' }));
    expect(screen.getByRole('button', { name: 'Add files' })).toBeInTheDocument();
  });

  it('scans a picked folder locally, explains exclusions and secrets, and sends nothing', async () => {
    const { urls } = mockFetch();
    const log: string[] = [];
    Object.assign(window, {
      showDirectoryPicker: vi.fn(() => Promise.resolve(fakeHandle('shop', PROJECT, log))),
    });
    const user = userEvent.setup();
    await openFolderMode(user);
    await user.click(await screen.findByRole('button', { name: 'Select folder' }));

    const result = await screen.findByLabelText('Folder scan result');
    expect(result).toHaveTextContent('shop');
    expect(result).toHaveTextContent(/5 files can be analyzed/);
    expect(result).toHaveTextContent(/tokens, estimated/);
    expect(result).toHaveTextContent('3 excluded items, never read · 1 .gitignore file applied');
    expect(result).toHaveTextContent(/Possibly sensitive \(\.env, keys, credentials\) 1/);
    expect(result).toHaveTextContent(/Installed dependencies \(.*\) 1/);
    expect(result).toHaveTextContent(/Ignored by \.gitignore 1/);

    expect(within(result).getByText('1 file blocked: credentials found')).toBeInTheDocument();
    expect(within(result).getByText('src/deploy.ts', { selector: 'strong' })).toBeInTheDocument();
    expect(within(result).getByText('1 file with possible secrets')).toBeInTheDocument();
    expect(within(result).getByText('src/db.ts', { selector: 'strong' })).toBeInTheDocument();
    expect(within(result).getByText(/cannot find every secret/)).toBeInTheDocument();

    // Privacy: excluded items were never read or opened, and no request was made.
    expect(log).not.toContain('read .env');
    expect(log).not.toContain('open node_modules');
    expect(log).not.toContain('open tmp');
    expect(urls().every((url) => url.endsWith('/api/health'))).toBe(true);
    expect(result).not.toHaveTextContent('hunter2');

    await user.click(within(result).getByRole('button', { name: 'Clear folder' }));
    expect(screen.queryByLabelText('Folder scan result')).not.toBeInTheDocument();
  });

  it('treats a cancelled picker as no selection', async () => {
    mockFetch();
    Object.assign(window, {
      showDirectoryPicker: vi.fn(() => Promise.reject(new DOMException('cancelled', 'AbortError'))),
    });
    const user = userEvent.setup();
    await openFolderMode(user);
    await user.click(await screen.findByRole('button', { name: 'Select folder' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Folder scan result')).not.toBeInTheDocument();
  });

  it('can cancel a running scan', async () => {
    mockFetch();
    const never: DirectoryHandleLike = {
      kind: 'directory',
      name: 'huge',
      values: () => ({
        [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => undefined) }),
      }),
    };
    Object.assign(window, { showDirectoryPicker: vi.fn(() => Promise.resolve(never)) });
    const user = userEvent.setup();
    await openFolderMode(user);
    await user.click(await screen.findByRole('button', { name: 'Select folder' }));

    expect(await screen.findByText(/Scanning…/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(
      screen.getByText('Scan cancelled. Nothing from the folder was kept.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Scanning…/)).not.toBeInTheDocument();
  });

  it('falls back to the folder input where the picker API is missing', async () => {
    const { urls } = mockFetch();
    const user = userEvent.setup({ applyAccept: false });
    await openFolderMode(user);
    expect(screen.getByText(/may ask to “upload” the files/)).toBeInTheDocument();

    const file = (path: string, content: string) => {
      const value = new File([content], path.split('/').pop() ?? path);
      Object.defineProperty(value, 'webkitRelativePath', { value: path });
      return value;
    };
    await user.upload(screen.getByLabelText('Choose a project folder'), [
      file('shop/src/cart.ts', 'export const a = 1;\n'),
      file('shop/.env', 'SECRET=1'),
      file('shop/node_modules/lib/index.js', 'x'),
    ]);

    const result = await screen.findByLabelText('Folder scan result');
    expect(result).toHaveTextContent(/1 file can be analyzed/);
    expect(result).toHaveTextContent('2 excluded items, never read');
    expect(urls().every((url) => url.endsWith('/api/health'))).toBe(true);
  });

  it('explains that project folders need a desktop browser on small screens', async () => {
    mockFetch();
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query === '(max-width: 639px)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    const user = userEvent.setup();
    await openFolderMode(user);
    expect(screen.getByText('Project folders need a desktop browser')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Select folder' })).not.toBeInTheDocument();
  });
});

describe('file tree preview and selection (Stage 4.2)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window, 'showDirectoryPicker');
  });

  async function scan(tree: Tree, name = 'shop') {
    const api = mockFetch();
    const log: string[] = [];
    Object.assign(window, {
      showDirectoryPicker: vi.fn(() => Promise.resolve(fakeHandle(name, tree, log))),
    });
    const user = userEvent.setup();
    await openFolderMode(user);
    await user.click(await screen.findByRole('button', { name: 'Select folder' }));
    await screen.findByLabelText('Folder scan result');
    return { user, api, log, tree: screen.getByRole('tree', { name: `Files in ${name}` }) };
  }

  const item = (name: string | RegExp) => screen.getByRole('treeitem', { name });
  const itemNames = () =>
    screen.getAllByRole('treeitem').map((row) => row.querySelector('[class*="name"]')?.textContent);
  const selectionText = () => screen.getByRole('group', { name: 'Selected files' }).textContent;

  it('shows the folder as a tree with excluded items and their reasons', async () => {
    await scan(PROJECT);
    expect(itemNames()).toEqual(['node_modules', 'src', 'tmp', '.env', 'package.json']);

    const modules = item(/^node_modules/);
    expect(modules).toHaveTextContent('Dependencies');
    expect(modules).toHaveTextContent('not opened');
    expect(modules).toHaveAttribute('aria-disabled', 'true');
    expect(modules).not.toHaveAttribute('aria-expanded');
    expect(item(/^tmp/)).toHaveTextContent('.gitignore');
    expect(item(/^\.env/)).toHaveTextContent('Sensitive');
    expect(
      within(item(/^\.env/)).getByTitle('Possibly sensitive (.env, keys, credentials)'),
    ).toBeInTheDocument();
    expect(item(/^src/)).toHaveAttribute('aria-expanded', 'false');
    expect(item(/^src/)).toHaveTextContent('3 files');
  });

  it('selects files and folders with the mouse and shows counts, characters, and tokens', async () => {
    const { user, api } = await scan(PROJECT);
    expect(selectionText()).toMatch(
      /0 files selected · 0 \/ 20 files · 0 \/ 150,000 characters · ≈ 0 tokens \(estimated\)/,
    );

    await user.click(item(/^src/));
    expect(item(/^src/)).toHaveAttribute('aria-expanded', 'true');

    // A blocked file is shown with its reason and cannot be selected.
    const deploy = item(/^deploy\.ts/);
    expect(deploy).toHaveTextContent('Blocked: a private key (line 1)');
    expect(deploy).toHaveAttribute('aria-disabled', 'true');
    await user.click(deploy);
    expect(deploy).not.toHaveAttribute('aria-checked');

    await user.click(item(/^cart\.ts/));
    expect(item(/^cart\.ts/)).toHaveAttribute('aria-checked', 'true');
    expect(item(/^src/)).toHaveAttribute('aria-checked', 'mixed');
    expect(item(/^src/)).toHaveTextContent('1 of 3 selected');
    expect(selectionText()).toMatch(
      /1 file selected · 1 \/ 20 files · 64 \/ 150,000 characters · ≈ 16 tokens/,
    );

    // The folder checkbox completes the folder (selectable files only).
    const srcCheckbox = item(/^src/).querySelector('[class*="checkHit"]');
    if (!srcCheckbox) throw new Error('missing checkbox');
    await user.click(srcCheckbox);
    expect(item(/^src/)).toHaveAttribute('aria-checked', 'true');
    expect(item(/^src/)).toHaveAttribute('aria-expanded', 'true');
    expect(selectionText()).toMatch(/3 files selected · 3 \/ 20 files/);
    expect(item(/^db\.ts/)).toHaveTextContent('Possible secret (line 1)');
    expect(selectionText()).toMatch(/1 selected file has possible secrets/);
    expect(deploy).not.toHaveAttribute('aria-checked');

    await user.click(srcCheckbox);
    expect(selectionText()).toMatch(/^0 files selected · 0 \/ 20 files/);

    await user.click(screen.getByRole('button', { name: 'Select all 4' }));
    expect(selectionText()).toMatch(/4 files selected · 4 \/ 20 files/);
    await user.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(selectionText()).toMatch(/^0 files selected/);

    // Selecting never sends anything.
    expect(api.urls().every((url) => url.endsWith('/api/health'))).toBe(true);
    expect(selectionText()).toMatch(/Nothing is sent until you click\s+Review with AI/);
  });

  it('is fully keyboard operable (WAI-ARIA tree)', async () => {
    const { user, tree } = await scan(PROJECT);
    // One tab stop: the first item.
    expect(
      within(tree)
        .getAllByRole('treeitem')
        .filter((row) => row.tabIndex === 0),
    ).toHaveLength(1);
    await user.click(screen.getByRole('searchbox', { name: 'Search files' }));
    await user.tab();
    await user.tab();
    expect(item(/^node_modules/)).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(item(/^src/)).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(item(/^src/)).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{ArrowRight}');
    expect(item(/^cart\.ts/)).toHaveFocus();
    await user.keyboard(' ');
    expect(item(/^cart\.ts/)).toHaveAttribute('aria-checked', 'true');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(item(/^db\.ts/)).toHaveAttribute('aria-checked', 'true');

    await user.keyboard('{ArrowLeft}');
    expect(item(/^src/)).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(item(/^src/)).toHaveAttribute('aria-expanded', 'false');
    await user.keyboard('{Enter}');
    expect(item(/^src/)).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard(' ');
    expect(item(/^src/)).toHaveAttribute('aria-checked', 'true');

    await user.keyboard('{End}');
    expect(item(/^package\.json/)).toHaveFocus();
    await user.keyboard('{Home}');
    expect(item(/^node_modules/)).toHaveFocus();
    // Space on an excluded item does nothing.
    await user.keyboard(' ');
    expect(item(/^node_modules/)).not.toHaveAttribute('aria-checked');
    expect(item(/^node_modules/).tabIndex).toBe(0);
  });

  it('searches files, selects matches, and can hide excluded items', async () => {
    const { user } = await scan(PROJECT);
    const search = screen.getByRole('searchbox', { name: 'Search files' });

    await user.type(search, 'PRICE');
    expect(itemNames()).toEqual(['src', 'price.ts']);
    await user.click(screen.getByRole('button', { name: 'Select 1 shown' }));
    expect(item(/^price\.ts/)).toHaveAttribute('aria-checked', 'true');

    await user.clear(search);
    await user.type(search, 'zzz');
    expect(screen.getByText('No files match “zzz”.')).toBeInTheDocument();

    await user.clear(search);
    await user.click(screen.getByRole('checkbox', { name: 'Show excluded items' }));
    expect(itemNames()).toEqual(['src', 'package.json']);
    // The selection survives searching and filtering.
    expect(selectionText()).toMatch(/^1 file selected · 1 \/ 20 files/);
  });

  it('warns when the selection is over the review limits', async () => {
    const many: Tree = Object.fromEntries(
      Array.from({ length: 25 }, (_, i) => [`m${i}.ts`, `${'x'.repeat(7000)}\n`]),
    );
    const { user } = await scan(many, 'big');
    await user.click(screen.getByRole('button', { name: 'Select all 25' }));
    expect(selectionText()).toMatch(/A review can include at most 20 related files\. Deselect 5\./);
    expect(selectionText()).toMatch(/may total at most 150,000 characters\. Deselect about 25,025/);
  });

  it('keeps the scan and selection when switching to manual mode and back', async () => {
    const { user } = await scan(PROJECT);
    await user.click(screen.getByRole('button', { name: 'Select all 4' }));
    await user.click(screen.getByRole('button', { name: 'Add files manually' }));
    expect(screen.queryByRole('tree')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add files' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Project folder (preview)' }));
    expect(selectionText()).toMatch(/^4 files selected · 4 \/ 20 files/);
  });

  it('starts with an empty selection for every new scan', async () => {
    const { user } = await scan(PROJECT);
    await user.click(screen.getByRole('button', { name: 'Select all 4' }));
    await user.click(await screen.findByRole('button', { name: 'Select folder' }));
    await screen.findByLabelText('Folder scan result');
    expect(selectionText()).toMatch(/^0 files selected · 0 \/ 20 files/);
  });

  it('renders and selects a 5,000-file folder', async () => {
    const big: Tree = {
      src: Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`f${i}.ts`, 'export {};\n'])),
    };
    const { user } = await scan(big, 'large');
    const started = performance.now();
    await user.click(item(/^src/));
    expect(screen.getAllByRole('treeitem')).toHaveLength(5001);
    await user.click(screen.getByRole('button', { name: 'Select all 5,000' }));
    expect(item(/^src/)).toHaveAttribute('aria-checked', 'true');
    expect(selectionText()).toMatch(/^5,000 files selected · 5,000 \/ 20 files/);
    // Generous bound for jsdom; real-browser timing is measured manually.
    expect(performance.now() - started).toBeLessThan(10_000);
  }, 20_000);
});
