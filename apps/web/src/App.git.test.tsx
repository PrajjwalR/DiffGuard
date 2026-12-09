/// <reference types="node" />
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { DirectoryHandleLike, FileHandleLike } from '@ai-code-reviewer/repo-scan';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { GitOp } from './repo/git-protocol';
import type { FolderScan, FolderScanner } from './repo/scan-protocol';

// The scan worker and its Git module run on the main thread in tests; the code is the same.
vi.mock('./repo/worker-scanner', async () => {
  const { fromDirectoryHandle, scanFolder } = await import('@ai-code-reviewer/repo-scan');
  const { createGitWorker } = await import('./repo/git-worker');
  const workerScanner: FolderScanner = {
    scan(source) {
      if (source.kind !== 'handle') throw new Error('tests use handles');
      const root = fromDirectoryHandle(source.handle);
      const session = scanFolder(root);
      const git = session.then((scanned) => createGitWorker(root, scanned.result));
      return {
        result: session.then((scanned) => scanned.result),
        read: async (paths) => {
          const scanned = await session;
          return Promise.all(paths.map((path) => scanned.readFile(path)));
        },
        // Typed per operation in the real client; the mock forwards any operation.
        git: ((request: GitOp) => git.then((runGit) => runGit(request))) as FolderScan['git'],
        cancel: () => undefined,
      };
    },
  };
  return { workerScanner };
});

let base: string;
let repo: string;
const run = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  }).trim();
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
};

/** A directory handle over a real folder on disk. */
function handleFor(dir: string, name: string): DirectoryHandleLike {
  return {
    kind: 'directory',
    name,
    async *values() {
      for (const child of readdirSync(dir)) {
        const full = join(dir, child);
        await Promise.resolve();
        if (statSync(full).isDirectory()) yield handleFor(full, child);
        else {
          const file: FileHandleLike = {
            kind: 'file',
            name: child,
            getFile: () => {
              const bytes = readFileSync(full);
              return Promise.resolve({
                size: bytes.byteLength,
                lastModified: statSync(full).mtimeMs,
                arrayBuffer: () =>
                  Promise.resolve(
                    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
                  ),
              });
            },
          };
          yield file;
        }
      }
    },
  };
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'acr-web-git-'));
  repo = join(base, 'shop');
  mkdirSync(repo);
  run('init', '-q', '-b', 'main');
  run('config', 'user.name', 'Test Author');
  run('config', 'user.email', 'author@example.com');
  run('config', 'commit.gpgsign', 'false');
  write('src/price.ts', 'export const price = (n: number) => n * 2;\n');
  write('src/cart.ts', "import { price } from './price';\nexport const total = () => price(1);\n");
  run('add', '-A');
  run('commit', '-q', '-m', 'Initial commit');
  run('checkout', '-q', '-b', 'feature');
  write('src/price.ts', 'export const price = (n: number) => n * 3;\n');
  run('commit', '-q', '-am', 'Price triples');
  run('checkout', '-q', 'main');
  write('src/cart.ts', "import { price } from './price';\nexport const total = () => price(2);\n");
  write(
    'src/promo.ts',
    "import { total } from './cart';\nexport const promo = () => total() - 1;\n",
  );
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

describe('Git history in project folder mode (Phase 6)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window, 'showDirectoryPicker');
  });

  it('lists uncommitted and branch changes, and loads a file into Step 1 without sending anything', async () => {
    const fetchMock = vi.fn((_input: RequestInfo | URL) =>
      Promise.resolve(
        json({ status: 'ok', service: 'api', uptimeSeconds: 1, timestamp: '2026-01-01T00:00:00Z' }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    Object.assign(window, {
      showDirectoryPicker: vi.fn(() => Promise.resolve(handleFor(repo, 'shop'))),
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole('button', { name: 'Project folder (preview)' }));
    await user.click(await screen.findByRole('button', { name: 'Select folder' }));

    const panel = await screen.findByRole('region', { name: 'Git history' });
    // Nothing in .git is read until the user asks.
    expect(within(panel).getByText(/This folder is a Git repository/)).toBeInTheDocument();
    expect(within(panel).queryByLabelText('From')).not.toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Read Git history' }));
    expect(await within(panel).findByText(/^On main · [0-9a-f]{7}$/)).toBeInTheDocument();
    expect(within(panel).getByLabelText('To')).toHaveValue('working');

    // Uncommitted changes against HEAD.
    await user.click(within(panel).getByRole('button', { name: 'Show changed files' }));
    const changed = await within(panel).findByRole('list', { name: 'Changed files' });
    expect(
      within(changed)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      expect.stringContaining('src/cart.ts') as string,
      expect.stringContaining('src/promo.ts') as string,
    ]);

    // Both uncommitted changes, reviewed together (Stage 8.3).
    await user.click(within(panel).getByRole('checkbox', { name: 'Review src/cart.ts together' }));
    await user.click(within(panel).getByRole('checkbox', { name: 'Review src/promo.ts together' }));
    await user.click(within(panel).getByRole('button', { name: 'Review 2 files together' }));
    const strip = await screen.findByRole('region', { name: 'Changed files reviewed together' });
    expect(within(strip).getByText('src/promo.ts')).toBeInTheDocument();
    expect(screen.getByLabelText(/File name/)).toHaveValue('src/cart.ts');

    // main → feature.
    await user.selectOptions(within(panel).getByLabelText('From'), 'main');
    await user.selectOptions(within(panel).getByLabelText('To'), 'feature');
    await user.click(within(panel).getByRole('button', { name: 'Show changed files' }));
    expect(
      await within(panel).findByText('1 changed file between main and feature.'),
    ).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Load src/price.ts into Step 1' }));

    expect(
      await screen.findByText(/Loaded src\/price\.ts \(main → feature\) into Step 1/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/File name/)).toHaveValue('src/price.ts');
    expect(screen.getByLabelText('Original (version A)')).toHaveValue(
      'export const price = (n: number) => n * 2;\n',
    );
    expect(screen.getByLabelText('Modified (version B)')).toHaveValue(
      'export const price = (n: number) => n * 3;\n',
    );
    // Reading Git sent nothing.
    expect(
      fetchMock.mock.calls.map(([input]) => (typeof input === 'string' ? input : 'other')),
    ).toEqual(['/api/health']);
  });
});
