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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scanFolder } from '../scan.js';
import type { ScanEntry, ScanRoot } from '../sources.js';
import { pathReaderFromRoot } from './git-fs.js';
import { openGitRepository, workingFilesFromScan } from './repository.js';
import type { GitRepository } from './repository.js';

const PRIVATE_KEY = ['-----BEGIN ', 'RSA PRIVATE', ' KEY-----\nabc'].join('');

/** A ScanRoot over a real folder, recording which files had their contents read. */
function nodeRoot(dir: string, contentReads: string[]): ScanRoot {
  const entries = (path: string): AsyncIterable<ScanEntry> => ({
    async *[Symbol.asyncIterator]() {
      for (const name of readdirSync(join(dir, path))) {
        const relative = path ? `${path}/${name}` : name;
        const full = join(dir, relative);
        if (statSync(full).isDirectory()) {
          yield { kind: 'directory', name, entries: () => entries(relative) };
        } else {
          yield {
            kind: 'file',
            name,
            file: () => {
              const { size, mtimeMs } = statSync(full);
              return Promise.resolve({
                size,
                lastModified: mtimeMs,
                arrayBuffer: () => {
                  contentReads.push(relative);
                  const bytes = readFileSync(full);
                  return Promise.resolve(
                    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
                  );
                },
              });
            },
          };
        }
      }
      await Promise.resolve();
    },
  });
  return { name: 'repo', entries: () => entries('') };
}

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

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'acr-git-'));
  repo = join(base, 'repo');
  mkdirSync(repo);
  run('init', '-q', '-b', 'main');
  run('config', 'user.name', 'Test Author');
  run('config', 'user.email', 'author@example.com');
  run('config', 'commit.gpgsign', 'false');
  write('src/price.ts', 'export const price = (n: number) => n * 2;\n');
  write('src/cart.ts', "import { price } from './price';\nexport const total = () => price(1);\n");
  write('src/old.ts', 'export const old = 1;\n');
  write('.env', 'TOKEN=committed-by-mistake\n');
  write('node_modules/dep/index.js', 'module.exports = 1;\n');
  write('.gitignore', 'tmp/\n');
  run('add', '-A', '-f');
  run('commit', '-q', '-m', 'Initial commit');
  run('tag', 'v1');

  run('checkout', '-q', '-b', 'feature');
  write('src/price.ts', 'export const price = (n: number) => n * 3;\n');
  write('src/tax.ts', 'export const tax = (n: number) => n * 0.2;\n');
  rmSync(join(repo, 'src/old.ts'));
  write('.env', 'TOKEN=changed-too\n');
  write('src/deploy.ts', `export const key = \`${PRIVATE_KEY}\`;\n`);
  run('add', '-A', '-f');
  run('commit', '-q', '-m', 'Price triples\n\nLonger body.');
  run('gc', '-q'); // objects are now in a packfile
  run('checkout', '-q', 'main');

  // Uncommitted changes in the working folder.
  write('src/cart.ts', "import { price } from './price';\nexport const total = () => price(2);\n");
  write('src/new.ts', 'export const fresh = true;\n');
  rmSync(join(repo, 'src/old.ts'));
  write('tmp/scratch.ts', 'ignored\n');
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

async function open(reads: string[] = []): Promise<GitRepository> {
  const root = nodeRoot(repo, reads);
  const scanned = await scanFolder(root);
  const reader = pathReaderFromRoot(root);
  const opened = await openGitRepository(reader, workingFilesFromScan(scanned.result, reader));
  if (opened.kind !== 'ok') throw new Error(opened.kind);
  return opened.repository;
}

describe('openGitRepository', () => {
  it('reads branches, tags, HEAD, and history', async () => {
    const repository = await open();
    expect(await repository.info()).toEqual({
      branch: 'main',
      head: run('rev-parse', 'HEAD'),
      branches: ['feature', 'main'],
      tags: ['v1'],
    });
    const log = await repository.log('feature');
    expect(log.map((commit) => commit.subject)).toEqual(['Price triples', 'Initial commit']);
    expect(log[0]).toMatchObject({ author: 'Test Author', oid: run('rev-parse', 'feature') });
  });

  it('lists changes between two refs, from packed objects, never listing excluded paths', async () => {
    const repository = await open();
    const { changes, excluded } = await repository.changes('main', { kind: 'ref', ref: 'feature' });
    expect(changes).toEqual([
      { path: 'src/deploy.ts', status: 'added' },
      { path: 'src/old.ts', status: 'deleted' },
      { path: 'src/price.ts', status: 'modified' },
      { path: 'src/tax.ts', status: 'added' },
    ]);
    // .env changed but is excluded by default; node_modules/ is never walked.
    expect(excluded).toBe(1);
  });

  it('lists uncommitted changes against the working folder', async () => {
    const repository = await open();
    const { changes } = await repository.changes('HEAD', { kind: 'working' });
    expect(changes).toEqual([
      { path: 'src/cart.ts', status: 'modified' },
      { path: 'src/new.ts', status: 'added' },
      { path: 'src/old.ts', status: 'deleted' },
    ]);
  });

  it('loads both versions of a file, by ref, short commit id, or from the working folder', async () => {
    const repository = await open();
    expect(
      await repository.readVersions('src/price.ts', 'main', { kind: 'ref', ref: 'feature' }),
    ).toEqual({
      ok: true,
      path: 'src/price.ts',
      original: 'export const price = (n: number) => n * 2;\n',
      modified: 'export const price = (n: number) => n * 3;\n',
      secrets: [],
    });
    const short = run('rev-parse', '--short', 'HEAD');
    const working = await repository.readVersions('src/cart.ts', short, { kind: 'working' });
    expect(working).toMatchObject({
      ok: true,
      modified: expect.stringContaining('price(2)') as string,
    });
    const added = await repository.readVersions('src/new.ts', 'HEAD', { kind: 'working' });
    expect(added).toMatchObject({
      ok: true,
      original: '',
      modified: 'export const fresh = true;\n',
    });
  });

  it('refuses excluded paths and files with credentials', async () => {
    const repository = await open();
    expect(
      await repository.readVersions('.env', 'main', { kind: 'ref', ref: 'feature' }),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining('Excluded by default') as string,
    });
    expect(
      await repository.readVersions('src/deploy.ts', 'main', { kind: 'ref', ref: 'feature' }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('can never be sent') as string });
  });

  it('never reads the contents of excluded or ignored files in the working folder', async () => {
    const reads: string[] = [];
    const repository = await open(reads);
    const scanReads = new Set(reads);
    reads.length = 0;
    await repository.changes('main', { kind: 'ref', ref: 'feature' });
    await repository.changes('HEAD', { kind: 'working' });
    await repository.readVersions('src/cart.ts', 'HEAD', { kind: 'working' });
    const outsideGit = reads.filter((path) => !path.startsWith('.git/'));
    expect(outsideGit.every((path) => scanReads.has(path) && path.startsWith('src/'))).toBe(true);
    expect(reads).not.toContain('.env');
    expect(reads.some((path) => path.startsWith('node_modules/') || path.startsWith('tmp/'))).toBe(
      false,
    );
  });

  it('reports folders without Git, and worktrees, instead of failing', async () => {
    const plain = mkdtempSync(join(base, 'plain-'));
    writeFileSync(join(plain, 'a.ts'), 'x');
    const reader = pathReaderFromRoot(nodeRoot(plain, []));
    const none = await openGitRepository(reader, {
      has: () => false,
      paths: () => [],
      file: () => Promise.resolve(null),
    });
    expect(none.kind).toBe('none');
    writeFileSync(join(plain, '.git'), 'gitdir: ../elsewhere\n');
    const worktree = await openGitRepository(pathReaderFromRoot(nodeRoot(plain, [])), {
      has: () => false,
      paths: () => [],
      file: () => Promise.resolve(null),
    });
    expect(worktree).toMatchObject({ kind: 'unsupported' });
  });
});
