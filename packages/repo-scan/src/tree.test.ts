import { describe, expect, it } from 'vitest';
import type { ScannedFile, ScanResult } from './scan.js';
import {
  buildFileTree,
  folderCheckState,
  lockedSelectable,
  selectedCounts,
  selectionTotals,
  toggleSelection,
  visibleRows,
} from './tree.js';
import type { FileTree, RowOptions } from './tree.js';

const file = (path: string, extra: Partial<ScannedFile> = {}): ScannedFile => ({
  path,
  language: 'typescript',
  bytes: 100,
  chars: 100,
  lines: 5,
  overContextLimit: false,
  secrets: [],
  imports: [],
  computedImports: [],
  ...extra,
});

const RESULT: ScanResult = {
  rootName: 'shop',
  files: [
    file('README.md', { chars: 40 }),
    file('src/cart.ts', { chars: 1000 }),
    file('src/price.ts', { chars: 500 }),
    file('src/db.ts', {
      chars: 200,
      secrets: [
        {
          rule: 'hardcoded-secret',
          label: 'a hard-coded password, token, or key',
          confidence: 'possible',
          line: 2,
        },
      ],
    }),
    file('src/deploy.ts', {
      secrets: [{ rule: 'private-key', label: 'a private key', confidence: 'high', line: 1 }],
    }),
    file('src/huge.ts', { chars: 60_000, overContextLimit: true }),
    file('src/lib/util.ts', { chars: 300 }),
    file('src/lib/Zeta.ts', { chars: 10 }),
    file('src/lib/alpha10.ts', { chars: 10 }),
    file('src/lib/alpha2.ts', { chars: 10 }),
  ],
  excluded: [
    { path: '.env', kind: 'file', reason: 'sensitive' },
    { path: 'node_modules', kind: 'directory', reason: 'dependencies' },
    { path: 'src/gen', kind: 'directory', reason: 'gitignored' },
    { path: 'src/logo.png', kind: 'file', reason: 'binary-type' },
  ],
  gitignoreFiles: 1,
  truncated: false,
  stats: { entries: 20, bytesRead: 1000, durationMs: 1 },
};

const names = (tree: FileTree, options: Partial<RowOptions> = {}) =>
  visibleRows(tree, { expanded: new Set(), query: '', showExcluded: true, ...options }).map(
    (row) =>
      `${'  '.repeat(row.level - 1)}${row.node.name}${row.node.kind === 'folder' ? '/' : ''}`,
  );

describe('buildFileTree', () => {
  const tree = buildFileTree(RESULT);

  it('nests files and excluded items under their folders, folders first, natural order', () => {
    expect(names(tree, { expanded: new Set(['src', 'src/lib']) })).toEqual([
      'node_modules/',
      'src/',
      '  gen/',
      '  lib/',
      '    alpha2.ts',
      '    alpha10.ts',
      '    util.ts',
      '    Zeta.ts',
      '  cart.ts',
      '  db.ts',
      '  deploy.ts',
      '  huge.ts',
      '  logo.png',
      '  price.ts',
      '.env',
      'README.md',
    ]);
  });

  it('classifies every file', () => {
    const status = (path: string) => {
      const node = tree.byPath.get(path);
      return node?.kind === 'file' ? node.status : node?.exclusion;
    };
    expect(status('src/cart.ts')).toBe('selectable');
    expect(status('src/db.ts')).toBe('selectable');
    expect(status('src/deploy.ts')).toBe('blocked');
    expect(status('src/huge.ts')).toBe('too-long');
    expect(status('.env')).toBe('excluded');
    expect(status('node_modules')).toBe('dependencies');
  });

  it('counts selectable files per folder', () => {
    expect(tree.root.selectableCount).toBe(8);
    expect(tree.selectableUnder.get('src')).toHaveLength(7);
    expect(tree.selectableUnder.get('src/lib')).toHaveLength(4);
    expect(tree.selectableUnder.get('node_modules')).toEqual([]);
  });

  it('reports positions and parents for accessibility', () => {
    const rows = visibleRows(tree, { expanded: new Set(['src']), query: '', showExcluded: true });
    const cart = rows.find((row) => row.node.path === 'src/cart.ts');
    expect(cart).toMatchObject({ level: 2, parentPath: 'src', posInSet: 3, setSize: 8 });
    const src = rows.find((row) => row.node.path === 'src');
    expect(src).toMatchObject({ level: 1, parentPath: null, expanded: true });
  });

  it('never expands folders that were excluded (they were never opened)', () => {
    const rows = visibleRows(tree, {
      expanded: new Set(['node_modules']),
      query: '',
      showExcluded: true,
    });
    expect(rows.find((row) => row.node.path === 'node_modules')?.expanded).toBe(false);
  });
});

describe('selection', () => {
  const tree = buildFileTree(RESULT);

  it('toggles single selectable files only', () => {
    let selected = toggleSelection(tree, new Set(), 'src/cart.ts');
    expect([...selected]).toEqual(['src/cart.ts']);
    for (const path of ['src/deploy.ts', 'src/huge.ts', '.env', 'nope.ts']) {
      selected = toggleSelection(tree, selected, path);
    }
    expect([...selected]).toEqual(['src/cart.ts']);
    expect(toggleSelection(tree, selected, 'src/cart.ts').size).toBe(0);
  });

  it('selects every selectable file in a folder, then clears it', () => {
    const all = toggleSelection(tree, new Set(), 'src');
    expect([...all].sort()).toEqual([
      'src/cart.ts',
      'src/db.ts',
      'src/lib/Zeta.ts',
      'src/lib/alpha10.ts',
      'src/lib/alpha2.ts',
      'src/lib/util.ts',
      'src/price.ts',
    ]);
    expect(toggleSelection(tree, all, 'src').size).toBe(0);
  });

  it('completes a partly selected folder before clearing it', () => {
    const partial = toggleSelection(tree, new Set(), 'src/lib/util.ts');
    expect(toggleSelection(tree, partial, 'src/lib').size).toBe(4);
  });

  it('derives folder check states', () => {
    const src = tree.byPath.get('src');
    const lib = tree.byPath.get('src/lib');
    if (src?.kind !== 'folder' || lib?.kind !== 'folder') throw new Error('missing');
    const none = selectedCounts(new Set());
    expect(folderCheckState(src, none)).toBe('unchecked');
    const some = selectedCounts(toggleSelection(tree, new Set(), 'src/lib'));
    expect(folderCheckState(lib, some)).toBe('checked');
    expect(folderCheckState(src, some)).toBe('mixed');
    expect(folderCheckState(tree.root, selectedCounts(toggleSelection(tree, new Set(), '')))).toBe(
      'checked',
    );
  });

  it('never selects locked files, and leaves them out of folder states', () => {
    const locked = new Set(['src/lib/util.ts']);
    const all = toggleSelection(tree, new Set(), 'src/lib', locked);
    expect([...all].sort()).toEqual(['src/lib/Zeta.ts', 'src/lib/alpha10.ts', 'src/lib/alpha2.ts']);
    expect(toggleSelection(tree, new Set(), 'src/lib/util.ts', locked).size).toBe(0);
    const lib = tree.byPath.get('src/lib');
    if (lib?.kind !== 'folder') throw new Error('missing');
    const lockedCounts = selectedCounts(lockedSelectable(tree, [...locked, '.env', 'nope']));
    expect(folderCheckState(lib, selectedCounts(all))).toBe('mixed');
    expect(folderCheckState(lib, selectedCounts(all), lockedCounts)).toBe('checked');
    // A second toggle clears the folder (every available file was selected).
    expect(toggleSelection(tree, all, 'src/lib', locked).size).toBe(0);
  });

  it('totals the selection against the existing context limits', () => {
    const selected = new Set(['src/cart.ts', 'src/db.ts', 'README.md']);
    expect(selectionTotals(tree, selected)).toEqual({
      files: 3,
      chars: 1240,
      tokens: 310,
      possibleSecrets: 1,
      overFileLimit: false,
      overCharLimit: false,
    });
  });

  it('flags selections over the file and character limits', () => {
    const many: ScanResult = {
      ...RESULT,
      files: Array.from({ length: 25 }, (_, i) => file(`f${i}.ts`, { chars: 8000 })),
      excluded: [],
    };
    const big = buildFileTree(many);
    const totals = selectionTotals(big, toggleSelection(big, new Set(), ''));
    expect(totals).toMatchObject({
      files: 25,
      chars: 200_000,
      overFileLimit: true,
      overCharLimit: true,
    });
  });
});

describe('search and excluded visibility', () => {
  const tree = buildFileTree(RESULT);

  it('shows matches with their folders expanded, regardless of expansion state', () => {
    expect(names(tree, { query: 'UTIL' })).toEqual(['src/', '  lib/', '    util.ts']);
  });

  it('matches folders by path and shows their direct path', () => {
    expect(names(tree, { query: 'node_mod' })).toEqual(['node_modules/']);
  });

  it('can hide excluded items', () => {
    expect(names(tree, { showExcluded: false })).toEqual(['src/', 'README.md']);
    expect(names(tree, { query: 'env', showExcluded: false })).toEqual([]);
  });

  it('handles 10,000 files quickly', () => {
    const big: ScanResult = {
      ...RESULT,
      files: Array.from({ length: 10_000 }, (_, i) => file(`pkg${i % 50}/src/m${i}.ts`)),
      excluded: [],
    };
    const started = performance.now();
    const bigTree = buildFileTree(big);
    const all = toggleSelection(bigTree, new Set(), '');
    const counts = selectedCounts(all);
    const rows = visibleRows(bigTree, { expanded: new Set(), query: 'm1', showExcluded: true });
    const elapsed = performance.now() - started;
    expect(all.size).toBe(10_000);
    expect(counts.get('')).toBe(10_000);
    expect(rows.length).toBeGreaterThan(1000);
    expect(elapsed).toBeLessThan(2000);
  });
});
