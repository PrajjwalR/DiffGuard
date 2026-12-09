import { describe, expect, it } from 'vitest';
import { directoryExclusion, fileExclusion } from './rules.js';
import { scanFolder } from './scan.js';
import type { ScanResult } from './scan.js';
import { collectDroppedFiles, fromDirectoryHandle, fromPathList } from './sources.js';
import {
  fakeDirectoryEntry,
  fakeFile,
  fakeHandle,
  fakePathList,
  newAccess,
} from './test-folder.js';
import type { FakeTree } from './test-folder.js';

// Fake credential, assembled at runtime so no literal token exists in the repository.
const PRIVATE_KEY = [
  '-----BEGIN ',
  'OPENSSH PRIVATE',
  ' KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----',
].join('');

const PROJECT: FakeTree = {
  '.gitignore': 'generated/\n*.log\n',
  '.env': 'API_KEY=real-secret',
  '.env.local': 'TOKEN=x',
  'package.json': '{ "name": "demo" }',
  'pnpm-lock.yaml': 'lockfileVersion: 9',
  'README.md': '# Demo\n',
  src: {
    'index.ts': "import { add } from './math';\nconsole.log(add(1, 2));\n",
    'math.ts': 'export const add = (a: number, b: number) => a + b;\n',
    'app.min.js': 'var a=1;',
    'logo.png': new Uint8Array([137, 80, 78, 71, 0, 0]),
    'debug.log': 'log line',
    'empty.ts': '   \n',
    'config.ts': 'const password = "hunter2hunter2";\n',
  },
  keys: { 'deploy.pem': PRIVATE_KEY, 'notes.ts': `export const k = \`${PRIVATE_KEY}\`;\n` },
  generated: { 'schema.ts': 'export {}' },
  node_modules: { react: { 'index.js': 'module.exports = {}' } },
  '.git': { HEAD: 'ref: refs/heads/main' },
  dist: { 'index.js': 'built' },
};

const reasons = (result: ScanResult) =>
  Object.fromEntries(result.excluded.map((entry) => [entry.path, entry.reason]));

describe('default rules', () => {
  it.each([
    ['.git', 'version-control'],
    ['node_modules', 'dependencies'],
    ['.venv', 'dependencies'],
    ['dist', 'build-output'],
    ['__pycache__', 'build-output'],
    ['.ssh', 'sensitive'],
  ])('never opens %s folders', (name, reason) => {
    expect(directoryExclusion(name)).toBe(reason);
  });

  it('opens ordinary folders', () => {
    expect(directoryExclusion('src')).toBeNull();
    expect(directoryExclusion('distribution')).toBeNull();
  });

  it.each([
    ['.env', 'sensitive'],
    ['config/.env.production', 'sensitive'],
    ['certs/server.key', 'sensitive'],
    ['id_ed25519', 'sensitive'],
    ['.npmrc', 'sensitive'],
    ['credentials.json', 'sensitive'],
    ['infra/terraform.tfstate', 'sensitive'],
    ['yarn.lock', 'lockfile'],
    ['public/app.min.js', 'generated'],
    ['assets/logo.svg', 'binary-type'],
    ['LICENSE', 'unsupported-type'],
    ['src/what"is.ts', 'unsupported-path'],
  ])('excludes %s as %s', (path, reason) => {
    expect(fileExclusion(path)).toBe(reason);
  });

  it.each(['src/index.ts', 'app/main.py', 'Dockerfile', 'README.md', 'src/env.ts'])(
    'allows %s',
    (path) => {
      expect(fileExclusion(path)).toBeNull();
    },
  );
});

describe('scanFolder', () => {
  it('lists readable source files and explains every exclusion', async () => {
    const access = newAccess();
    const { result } = await scanFolder(fromDirectoryHandle(fakeHandle('demo', PROJECT, access)));

    expect(result.rootName).toBe('demo');
    expect(result.files.map((file) => file.path)).toEqual([
      'keys/notes.ts',
      'package.json',
      'README.md',
      'src/config.ts',
      'src/index.ts',
      'src/math.ts',
    ]);
    expect(reasons(result)).toEqual({
      '.env': 'sensitive',
      '.env.local': 'sensitive',
      '.git': 'version-control',
      dist: 'build-output',
      generated: 'gitignored',
      'keys/deploy.pem': 'sensitive',
      node_modules: 'dependencies',
      'pnpm-lock.yaml': 'lockfile',
      'src/app.min.js': 'generated',
      'src/debug.log': 'gitignored',
      'src/empty.ts': 'empty',
      'src/logo.png': 'binary-type',
    });
    expect(result.gitignoreFiles).toBe(1);
    expect(result.truncated).toBe(false);
  });

  it('never reads excluded files or opens excluded folders', async () => {
    const access = newAccess();
    await scanFolder(fromDirectoryHandle(fakeHandle('demo', PROJECT, access)));
    for (const path of [
      '.env',
      '.env.local',
      'keys/deploy.pem',
      'pnpm-lock.yaml',
      'src/logo.png',
      'src/debug.log',
    ]) {
      expect(access.read).not.toContain(path);
    }
    for (const folder of ['node_modules', '.git', 'dist', 'generated']) {
      expect(access.opened).not.toContain(folder);
    }
    expect(access.opened).toEqual(expect.arrayContaining(['.', 'src', 'keys']));
  });

  it('flags secrets in readable files without keeping their contents', async () => {
    const { result } = await scanFolder(
      fromDirectoryHandle(fakeHandle('demo', PROJECT, newAccess())),
    );
    const byPath = Object.fromEntries(result.files.map((file) => [file.path, file]));
    expect(byPath['keys/notes.ts']?.secrets).toEqual([
      expect.objectContaining({ rule: 'private-key', confidence: 'high', line: 1 }),
    ]);
    expect(byPath['src/config.ts']?.secrets).toEqual([
      expect.objectContaining({ rule: 'hardcoded-secret', confidence: 'possible' }),
    ]);
    expect(byPath['src/math.ts']?.secrets).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('hunter2');
    expect(JSON.stringify(result)).not.toContain('PRIVATE KEY');
  });

  it('records size, language, and line counts', async () => {
    const { result } = await scanFolder(
      fromDirectoryHandle(fakeHandle('demo', PROJECT, newAccess())),
    );
    expect(result.files.find((file) => file.path === 'src/index.ts')).toMatchObject({
      language: 'typescript',
      lines: 2,
      overContextLimit: false,
    });
  });

  it('rejects binary content and invalid UTF-8 found by reading', async () => {
    const tree: FakeTree = {
      'data.ts': new Uint8Array([104, 105, 0, 1]),
      'latin1.py': new Uint8Array([0x63, 0x61, 0x66, 0xe9]),
    };
    const { result } = await scanFolder(fromDirectoryHandle(fakeHandle('x', tree, newAccess())));
    expect(reasons(result)).toEqual({ 'data.ts': 'binary-content', 'latin1.py': 'not-utf8' });
  });

  it('marks files too large to read without reading them', async () => {
    const access = newAccess();
    const tree: FakeTree = { 'big.ts': 'x'.repeat(2000), 'small.ts': 'const a = 1;' };
    const { result } = await scanFolder(fromDirectoryHandle(fakeHandle('x', tree, access)), {
      limits: { maxFileBytes: 1000 },
    });
    expect(reasons(result)).toEqual({ 'big.ts': 'too-large' });
    expect(access.read).toEqual(['small.ts']);
  });

  it('marks files over the per-file context limit', async () => {
    const tree: FakeTree = { 'long.ts': `${'a'.repeat(60_000)}\n` };
    const { result } = await scanFolder(fromDirectoryHandle(fakeHandle('x', tree, newAccess())));
    expect(result.files[0]?.overContextLimit).toBe(true);
  });
});

describe('.gitignore', () => {
  const scan = async (tree: FakeTree) =>
    (await scanFolder(fromDirectoryHandle(fakeHandle('x', tree, newAccess())))).result;

  it('applies nested files relative to their own folder', async () => {
    const result = await scan({
      'a.ts': 'a',
      'tmp.ts': 'a',
      packages: {
        '.gitignore': 'tmp.ts\n/local.ts\n',
        'tmp.ts': 'b',
        'local.ts': 'b',
        deep: { 'local.ts': 'c', 'tmp.ts': 'c' },
      },
    });
    expect(result.files.map((file) => file.path)).toEqual([
      'a.ts',
      'packages/deep/local.ts',
      'tmp.ts',
    ]);
    expect(result.gitignoreFiles).toBe(1);
  });

  it('lets a deeper file re-include what a parent ignored', async () => {
    const result = await scan({
      '.gitignore': '*.gen.ts\n',
      'a.gen.ts': 'a',
      keep: { '.gitignore': '!special.gen.ts\n', 'special.gen.ts': 'b', 'other.gen.ts': 'c' },
    });
    expect(result.files.map((file) => file.path)).toEqual(['keep/special.gen.ts']);
  });

  it('cannot re-include files inside an ignored folder, like Git', async () => {
    const result = await scan({
      '.gitignore': 'out-dir/\n!out-dir/keep.ts\n',
      'out-dir': { 'keep.ts': 'a' },
    });
    expect(result.files).toEqual([]);
    expect(reasons(result)).toEqual({ 'out-dir': 'gitignored' });
  });

  it('handles comments, blank lines, and anchored folder patterns', async () => {
    const result = await scan({
      '.gitignore': '# comment\n\n/cache\nlogs/\n',
      cache: { 'a.ts': 'a' },
      src: { cache: { 'b.ts': 'b' }, logs: { 'c.ts': 'c' } },
    });
    expect(result.files.map((file) => file.path)).toEqual(['src/cache/b.ts']);
  });

  it('does not let default exclusions be undone by .gitignore negation', async () => {
    const result = await scan({
      '.gitignore': '!.env\n!node_modules/\n',
      '.env': 'A=1',
      node_modules: { 'a.js': 'x' },
    });
    expect(reasons(result)).toEqual({ '.env': 'sensitive', node_modules: 'dependencies' });
  });
});

describe('limits and cancellation', () => {
  const manyFiles = (count: number): FakeTree =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => [
        `f${String(i).padStart(5, '0')}.ts`,
        `export const v${i} = ${i};\n`,
      ]),
    );

  it('stops listing at the entry limit and reports truncation', async () => {
    const { result } = await scanFolder(
      fromDirectoryHandle(fakeHandle('x', manyFiles(50), newAccess())),
      {
        limits: { maxEntries: 10 },
      },
    );
    expect(result.truncated).toBe(true);
    expect(result.files).toHaveLength(10);
  });

  it('stops reading at the read-bytes budget, listing the rest as not scanned', async () => {
    const { result } = await scanFolder(
      fromDirectoryHandle(fakeHandle('x', manyFiles(20), newAccess())),
      {
        limits: { maxReadBytes: 100 },
      },
    );
    expect(result.truncated).toBe(true);
    expect(result.files.length).toBeGreaterThan(0);
    expect(result.excluded.every((entry) => entry.reason === 'limit')).toBe(true);
    expect(result.files.length + result.excluded.length).toBe(20);
    expect(result.stats.bytesRead).toBeLessThanOrEqual(100);
  });

  it('stops at the depth limit', async () => {
    let tree: FakeTree = { 'leaf.ts': 'x' };
    for (let i = 0; i < 5; i++) tree = { [`d${i}`]: tree };
    const { result } = await scanFolder(fromDirectoryHandle(fakeHandle('x', tree, newAccess())), {
      limits: { maxDepth: 3 },
    });
    expect(result.truncated).toBe(true);
    expect(result.excluded).toEqual([{ path: 'd4/d3/d2/d1', kind: 'directory', reason: 'limit' }]);
  });

  it('can be cancelled mid-scan and reads nothing afterwards', async () => {
    const access = newAccess();
    const controller = new AbortController();
    const scan = scanFolder(fromDirectoryHandle(fakeHandle('x', manyFiles(2000), access)), {
      signal: controller.signal,
      onProgress: (progress) => {
        if (progress.entries >= 500) controller.abort();
      },
    });
    await expect(scan).rejects.toThrow(/abort/i);
    const readAtAbort = access.read.length;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(access.read.length).toBe(readAtAbort);
    expect(readAtAbort).toBe(0);
  });

  it('reports progress', async () => {
    const seen: number[] = [];
    await scanFolder(fromDirectoryHandle(fakeHandle('x', manyFiles(600), newAccess())), {
      onProgress: (progress) => seen.push(progress.entries),
    });
    expect(seen).toEqual([250, 500, 600]);
  });

  it('scans a 10,000-file project quickly', async () => {
    const tree: FakeTree = {
      node_modules: manyFiles(5000),
      src: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`m${i}`, manyFiles(100)])),
    };
    const access = newAccess();
    const started = performance.now();
    const { result } = await scanFolder(fromDirectoryHandle(fakeHandle('big', tree, access)));
    const elapsed = performance.now() - started;
    expect(result.files).toHaveLength(10_000);
    expect(access.opened).not.toContain('node_modules');
    expect(elapsed).toBeLessThan(5000);
  });
});

describe('re-reading at approval', () => {
  it('returns current content and re-checks secrets', async () => {
    const session = await scanFolder(fromDirectoryHandle(fakeHandle('demo', PROJECT, newAccess())));
    await expect(session.readFile('src/math.ts')).resolves.toMatchObject({
      ok: true,
      content: PROJECT.src && (PROJECT.src as FakeTree)['math.ts'],
      secrets: [],
    });
    await expect(session.readFile('keys/notes.ts')).resolves.toMatchObject({
      ok: true,
      secrets: [expect.objectContaining({ confidence: 'high' })],
    });
  });

  it('refuses files that were not scanned or were excluded', async () => {
    const session = await scanFolder(fromDirectoryHandle(fakeHandle('demo', PROJECT, newAccess())));
    for (const path of ['.env', 'node_modules/react/index.js', 'nope.ts', '../outside.ts']) {
      await expect(session.readFile(path)).resolves.toMatchObject({
        ok: false,
        reason: 'not-found',
      });
    }
  });

  it('detects files changed on disk since the scan', async () => {
    const access = newAccess();
    let version = 1;
    const root = fromDirectoryHandle({
      kind: 'directory',
      name: 'x',
      async *values() {
        await Promise.resolve();
        yield {
          kind: 'file',
          name: 'a.ts',
          getFile: () => Promise.resolve(fakeFile('const a = 1;', 'a.ts', access, version)),
        };
      },
    });
    const session = await scanFolder(root);
    version = 2;
    await expect(session.readFile('a.ts')).resolves.toEqual({
      ok: false,
      path: 'a.ts',
      reason: 'changed',
    });
  });
});

describe('every browser folder method gives the same result', () => {
  const expected = async () =>
    (await scanFolder(fromDirectoryHandle(fakeHandle('demo', PROJECT, newAccess())))).result;
  const comparable = (result: ScanResult) => ({
    files: result.files,
    excluded: result.excluded,
    rootName: result.rootName,
  });

  it('folder input (webkitdirectory): same result, even though the browser listed node_modules', async () => {
    const access = newAccess();
    const { result } = await scanFolder(fromPathList(fakePathList('demo', PROJECT, access)));
    expect(comparable(result)).toEqual(comparable(await expected()));
    expect(access.read).not.toContain('node_modules/react/index.js');
    expect(access.read).not.toContain('.env');
  });

  it('dropped folder (entries API): reads every batch and skips excluded folders while walking', async () => {
    const access = newAccess();
    const dropped = await collectDroppedFiles(
      fakeDirectoryEntry('demo', PROJECT, access, 3),
      (name) => directoryExclusion(name) !== null,
    );
    expect(access.opened).not.toContain('node_modules');
    expect(access.opened).not.toContain('.git');
    const { result } = await scanFolder(fromPathList(dropped.files, dropped.skippedDirectories));
    expect(comparable(result)).toEqual(comparable(await expected()));
  });

  it('dropped folder: more than 100 entries in one folder are all collected', async () => {
    const tree = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`f${i}.ts`, 'x']));
    const { files } = await collectDroppedFiles(
      fakeDirectoryEntry('big', tree, newAccess()),
      () => false,
    );
    expect(files).toHaveLength(250);
    expect(files[0]?.path).toBe('big/f0.ts');
  });

  it('dropped folder walk can be cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      collectDroppedFiles(
        fakeDirectoryEntry('x', { 'a.ts': 'x' }, newAccess()),
        () => false,
        controller.signal,
      ),
    ).rejects.toThrow(/abort/i);
  });

  it('path lists ignore traversal segments and use the selected folder name', async () => {
    const access = newAccess();
    const root = fromPathList([
      { path: 'proj/src/a.ts', file: fakeFile('const a = 1;', 'src/a.ts', access) },
      { path: 'proj/../etc/passwd.ts', file: fakeFile('x', 'evil', access) },
    ]);
    const { result } = await scanFolder(root);
    expect(result.rootName).toBe('proj');
    expect(result.files.map((file) => file.path)).toEqual(['src/a.ts']);
    expect(access.read).not.toContain('evil');
  });
});
