import { CONTEXT_LIMITS } from '@ai-code-reviewer/shared';
import { describe, expect, it } from 'vitest';
import { scanFolder } from './scan.js';
import type { ScanResult } from './scan.js';
import { fromDirectoryHandle } from './sources.js';
import {
  buildDependencyGraph,
  defaultSelection,
  fileRole,
  findChangedFile,
  suggestRelatedFiles,
} from './suggest.js';
import type { SuggestionResult } from './suggest.js';
import { fakeHandle, newAccess } from './test-folder.js';
import type { FakeTree } from './test-folder.js';

const scan = async (tree: FakeTree, name = 'shop'): Promise<ScanResult> =>
  (await scanFolder(fromDirectoryHandle(fakeHandle(name, tree, newAccess())))).result;

const PRIVATE_KEY = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ');

/** A small TypeScript shop with every relationship the suggestions use. */
const SHOP: FakeTree = {
  '.gitignore': 'generated/\n',
  'package.json': '{ "name": "shop" }',
  src: {
    'cart.ts': [
      "import { price } from './price';",
      "import type { Item } from './types';",
      "import { log } from '@/lib/log';",
      "import { z } from 'zod';",
      "import { schema } from '../generated/schema';",
      "import { gone } from './missing';",
      "import { v } from 'react/jsx-runtime';",
      'export const total = (items: Item[]) => items.reduce((s, i) => s + price(i), 0);',
    ].join('\n'),
    'price.ts': "import { round } from './util/round.js';\nexport const price = () => round(1);",
    'types.ts': 'export interface Item { id: string }',
    util: {
      'round.ts': "import { price } from '../price';\nexport const round = (n: number) => n;",
    },
    lib: { 'log.ts': 'export const log = () => undefined;' },
    'checkout.ts': "import { total } from './cart';\nexport const checkout = () => total([]);",
    'api.ts': "import { checkout } from './checkout';\nexport const api = checkout;",
    'cart.test.ts': "import { total } from './cart';\ntest('total', () => total([]));",
    'checkout.spec.ts': "import { checkout } from './checkout';\ncheckout();",
    'deploy.ts': `import { total } from './cart';\nconst key = \`${PRIVATE_KEY}\`;`,
    'big.ts': `import { total } from './cart';\n${'// filler\n'.repeat(6000)}`,
    'unrelated.ts': 'export const other = 1;',
  },
  tests: { 'cart.test.ts': 'test("cart by name", () => undefined);' },
  generated: { 'schema.ts': 'export const schema = 1;' },
};

const byPath = (result: SuggestionResult) =>
  new Map(result.suggestions.map((suggestion) => [suggestion.path, suggestion]));

describe('import resolution during the scan', () => {
  it('resolves JavaScript and TypeScript imports against the folder, labelling guesses', async () => {
    const result = await scan(SHOP);
    const cart = result.files.find((file) => file.path === 'src/cart.ts');
    expect(
      cart?.imports.map((ref) => [ref.specifier, ref.status, ref.target ?? ref.exclusion ?? null]),
    ).toEqual([
      ['./price', 'resolved', 'src/price.ts'],
      ['./types', 'resolved', 'src/types.ts'],
      ['@/lib/log', 'uncertain', 'src/lib/log.ts'],
      ['zod', 'external', null],
      ['../generated/schema', 'excluded', 'generated'],
      ['./missing', 'missing', null],
      ['react/jsx-runtime', 'external', null],
    ]);
    expect(cart?.imports[2]?.note).toMatch(/alias/i);
    // `./util/round.js` written in ESM style resolves to the TypeScript source.
    const price = result.files.find((file) => file.path === 'src/price.ts');
    expect(price?.imports[0]).toMatchObject({ status: 'resolved', target: 'src/util/round.ts' });
  });

  it('resolves index files, relative paths outside the folder, and baseUrl paths', async () => {
    const result = await scan({
      'main.ts': [
        "import ui from './ui';",
        "import up from '../../outside';",
        "import btn from 'components/button';",
        "import dot from '.';",
      ].join('\n'),
      'index.ts': 'export {};',
      ui: { 'index.tsx': 'export default 1;' },
      components: { 'button.tsx': 'export default 1;' },
    });
    const main = result.files.find((file) => file.path === 'main.ts');
    expect(main?.imports.map((ref) => [ref.status, ref.target ?? ref.note])).toEqual([
      ['resolved', 'ui/index.tsx'],
      ['missing', 'Points outside the selected folder'],
      ['uncertain', 'components/button.tsx'],
      ['resolved', 'index.ts'],
    ]);
  });

  it('resolves Python relative, absolute, submodule, sibling, and package imports', async () => {
    const result = await scan({
      app: {
        '__init__.py': '',
        'main.py': [
          'import os',
          'from . import helpers',
          'from .pricing import total',
          'from app.models import user, missing_name',
          'from ..outside import x',
          'import app.models',
          'from .nothing import y',
        ].join('\n'),
        'helpers.py': 'def help(): pass',
        'pricing.py': 'def total(): pass',
        models: { '__init__.py': 'X = 1', 'user.py': 'class User: pass' },
      },
      scripts: {
        'run.py': 'import tool\nimport backend.core.db\nimport app.helpers',
        'tool.py': 'x = 1',
      },
      server: { backend: { core: { 'db.py': 'x = 1' } } },
    });
    const main = result.files.find((file) => file.path === 'app/main.py');
    expect(main?.imports.map((ref) => [ref.specifier, ref.status, ref.target ?? null])).toEqual([
      ['os', 'external', null],
      ['.helpers', 'resolved', 'app/helpers.py'],
      ['.pricing', 'resolved', 'app/pricing.py'],
      ['app.models.user', 'resolved', 'app/models/user.py'],
      ['app.models', 'resolved', 'app/models/__init__.py'],
      ['..outside', 'missing', null],
      ['app.models', 'resolved', 'app/models/__init__.py'],
      ['.nothing', 'missing', null],
    ]);
    const run = result.files.find((file) => file.path === 'scripts/run.py');
    expect(run?.imports.map((ref) => [ref.status, ref.target])).toEqual([
      ['uncertain', 'scripts/tool.py'],
      ['uncertain', 'server/backend/core/db.py'],
      ['resolved', 'app/helpers.py'],
    ]);
  });

  it('records no imports for other languages', async () => {
    const result = await scan({ 'main.go': 'import "fmt"', 'a.rb': "require './b'" });
    expect(result.files.every((file) => file.imports.length === 0)).toBe(true);
  });
});

describe('suggestRelatedFiles', () => {
  it('ranks dependencies, tests, and importers, with reasons and steps', async () => {
    const graph = buildDependencyGraph(await scan(SHOP));
    const result = suggestRelatedFiles(graph, { path: 'src/cart.ts' });
    expect(result.suggestions.map((s) => [s.path, s.step, s.score])).toEqual([
      ['src/price.ts', 1, 100],
      ['src/cart.test.ts', 1, 95],
      ['src/types.ts', 1, 85],
      ['src/big.ts', 1, 90],
      ['src/checkout.ts', 1, 90],
      ['src/deploy.ts', 1, 90],
      ['src/lib/log.ts', 1, 60],
      ['tests/cart.test.ts', 1, 36],
      ['src/checkout.spec.ts', 2, 50],
      ['src/api.ts', 2, 45],
      ['src/util/round.ts', 2, 40],
    ].sort((a, b) => Number(a[1]) - Number(b[1]) || Number(b[2]) - Number(a[2]) || String(a[0]).localeCompare(String(b[0])))); // prettier-ignore
    const s = byPath(result);
    expect(s.get('src/price.ts')?.reasons[0]?.text).toBe('Imported by the changed file (line 1)');
    expect(s.get('src/types.ts')?.reasons[0]?.text).toBe(
      'Its types are imported by the changed file (line 2)',
    );
    expect(s.get('src/cart.test.ts')?.reasons[0]?.text).toBe(
      'Test that imports the changed file (line 1)',
    );
    expect(s.get('src/checkout.ts')?.reasons[0]?.text).toBe('Imports the changed file (line 1)');
    expect(s.get('src/api.ts')?.reasons[0]).toMatchObject({
      text: 'Imports `checkout.ts`, which imports the changed file',
      via: 'src/checkout.ts',
      uncertain: false,
    });
    expect(s.get('src/checkout.spec.ts')?.reasons[0]?.text).toBe(
      'Test of `checkout.ts`, which imports the changed file',
    );
    expect(s.get('src/util/round.ts')?.reasons[0]?.text).toBe(
      'Imported by `price.ts`, which the changed file imports',
    );
    expect(s.has('src/unrelated.ts')).toBe(false);
    expect(s.has('src/cart.ts')).toBe(false);
  });

  it('labels uncertain relationships and explains them', async () => {
    const s = byPath(
      suggestRelatedFiles(buildDependencyGraph(await scan(SHOP)), { path: 'src/cart.ts' }),
    );
    expect(s.get('src/lib/log.ts')).toMatchObject({ uncertain: true });
    expect(s.get('src/lib/log.ts')?.reasons[0]?.note).toMatch(/alias/i);
    expect(s.get('tests/cart.test.ts')).toMatchObject({ uncertain: true, role: 'test' });
    expect(s.get('tests/cart.test.ts')?.reasons[0]).toMatchObject({
      kind: 'test-name-match',
      note: 'Matched by file name only; no import of the changed file was found',
    });
  });

  it('marks blocked and over-limit files as not selectable', async () => {
    const s = byPath(
      suggestRelatedFiles(buildDependencyGraph(await scan(SHOP)), { path: 'src/cart.ts' }),
    );
    expect(s.get('src/deploy.ts')?.status).toBe('blocked');
    expect(s.get('src/big.ts')?.status).toBe('too-long');
    expect(s.get('src/price.ts')?.status).toBe('selectable');
  });

  it('lists imports of the changed file that cannot be suggested', async () => {
    const result = suggestRelatedFiles(buildDependencyGraph(await scan(SHOP)), {
      path: 'src/cart.ts',
    });
    expect(result.changedImports.missing.map((ref) => ref.specifier)).toEqual(['./missing']);
    expect(result.changedImports.excluded).toMatchObject([
      { specifier: '../generated/schema', target: 'generated', exclusion: 'gitignored' },
    ]);
    expect(result.changedImports.packages).toEqual(['zod', 'react']);
  });

  it('uses Version B imports (new imports count) and flags imports the change removed', async () => {
    const graph = buildDependencyGraph(await scan(SHOP));
    const result = suggestRelatedFiles(graph, {
      path: 'src/cart.ts',
      original: "import { price } from './price';\nimport { round } from './util/round';",
      modified: "import { price } from './price';\nimport { checkout } from './unrelated';",
    });
    const s = byPath(result);
    expect(s.get('src/unrelated.ts')).toMatchObject({ step: 1, score: 100 });
    expect(s.get('src/util/round.ts')?.reasons[0]).toMatchObject({
      kind: 'removed-import',
      text: 'Imported by Version A but not Version B (line 2): the change removed this import',
    });
    // The folder copy's imports are replaced by Version B's.
    expect(s.has('src/types.ts')).toBe(false);
  });

  it('handles circular imports without looping or suggesting the changed file', async () => {
    const graph = buildDependencyGraph(
      await scan({
        'a.ts': "import { b } from './b';\nexport const a = 1;",
        'b.ts': "import { c } from './c';\nimport { a } from './a';\nexport const b = 1;",
        'c.ts': "import { a } from './a';\nexport const c = 1;",
      }),
    );
    const result = suggestRelatedFiles(graph, { path: 'a.ts' });
    const s = byPath(result);
    expect([...s.keys()].sort()).toEqual(['b.ts', 'c.ts']);
    // b is both imported by and importing the changed file: one entry, both reasons.
    expect(
      s
        .get('b.ts')
        ?.reasons.map((reason) => reason.kind)
        .sort(),
    ).toEqual(['imported-by-change', 'imports-change']);
    expect(s.get('b.ts')?.score).toBe(105);
    expect(s.get('c.ts')?.step).toBe(1);
  });

  it('works for Python, including tests named after the module', async () => {
    const graph = buildDependencyGraph(
      await scan({
        app: {
          '__init__.py': '',
          'pricing.py': 'from .tax import rate\ndef total(): return rate',
          'tax.py': 'rate = 0.2',
          'orders.py': 'from app.pricing import total',
        },
        tests: {
          'test_pricing.py': 'from app import pricing',
          'test_orders.py': 'from app.orders import x',
        },
      }),
    );
    const s = byPath(suggestRelatedFiles(graph, { path: 'app/pricing.py' }));
    expect(s.get('app/tax.py')).toMatchObject({ step: 1, score: 100 });
    expect(s.get('app/orders.py')).toMatchObject({ step: 1, score: 90 });
    expect(s.get('tests/test_pricing.py')).toMatchObject({ step: 1, score: 95, uncertain: false });
    expect(s.get('tests/test_orders.py')).toMatchObject({ step: 2, score: 50 });
  });

  it('suggests only name-matched tests for languages without import detection', async () => {
    const graph = buildDependencyGraph(
      await scan({ 'cart.go': 'package cart', 'cart_test.go': 'package cart', 'other.go': 'x' }),
    );
    const result = suggestRelatedFiles(graph, { path: 'cart.go' });
    expect(result.language).toBeNull();
    expect(result.suggestions.map((s) => [s.path, s.uncertain])).toEqual([['cart_test.go', true]]);
  });

  it('reports computed imports of the changed file', async () => {
    const graph = buildDependencyGraph(await scan({ 'a.js': 'const m = require(name);' }));
    expect(suggestRelatedFiles(graph, { path: 'a.js' }).changedImports.computed).toEqual([
      { line: 1, form: 'require(…)' },
    ]);
  });
});

describe('defaultSelection', () => {
  it('selects certain, selectable suggestions without possible secrets, in rank order', async () => {
    const tree: FakeTree = {
      ...SHOP,
      src: {
        ...(SHOP.src as FakeTree),
        'checkout.ts': "import { total } from './cart';\nconst password = 'hunter2-real-value';",
      },
    };
    const result = suggestRelatedFiles(buildDependencyGraph(await scan(tree)), {
      path: 'src/cart.ts',
    });
    expect(defaultSelection(result.suggestions, { usedFiles: 0, usedChars: 0 })).toEqual([
      'src/price.ts',
      'src/cart.test.ts',
      'src/types.ts',
      'src/checkout.spec.ts',
      'src/api.ts',
      'src/util/round.ts',
    ]);
  });

  it('respects the files and characters already in the review, and unavailable files', async () => {
    const result = suggestRelatedFiles(buildDependencyGraph(await scan(SHOP)), {
      path: 'src/cart.ts',
    });
    const fullFiles = { usedFiles: CONTEXT_LIMITS.maxFiles - 2, usedChars: 0 };
    expect(defaultSelection(result.suggestions, fullFiles)).toHaveLength(2);
    const fullChars = { usedFiles: 0, usedChars: CONTEXT_LIMITS.maxTotalChars - 60 };
    // Only files of at most 60 characters fit.
    const small = defaultSelection(result.suggestions, fullChars);
    const chars = new Map(result.suggestions.map((s) => [s.path, s.chars]));
    expect(small.reduce((sum, path) => sum + (chars.get(path) ?? 0), 0)).toBeLessThanOrEqual(60);
    expect(
      defaultSelection(result.suggestions, { usedFiles: 0, usedChars: 0 }, (path) =>
        path.endsWith('price.ts'),
      ),
    ).not.toContain('src/price.ts');
  });
});

describe('findChangedFile', () => {
  it('matches by exact path, unique path ending, or offers the candidates', async () => {
    const graph = buildDependencyGraph(
      await scan({
        src: { 'cart.ts': 'x', a: { 'index.ts': 'x' }, b: { 'index.ts': 'x' } },
      }),
    );
    expect(findChangedFile(graph, 'src/cart.ts')).toEqual({ kind: 'exact', path: 'src/cart.ts' });
    expect(findChangedFile(graph, './SRC/Cart.ts')).toEqual({ kind: 'exact', path: 'src/cart.ts' });
    expect(findChangedFile(graph, 'cart.ts')).toEqual({ kind: 'suffix', path: 'src/cart.ts' });
    expect(findChangedFile(graph, 'shop/src/cart.ts')).toEqual({
      kind: 'suffix',
      path: 'src/cart.ts',
    });
    expect(findChangedFile(graph, 'lib/cart.ts')).toEqual({
      kind: 'ambiguous',
      candidates: ['src/cart.ts'],
    });
    expect(findChangedFile(graph, 'basket.ts')).toEqual({ kind: 'none' });
    expect(findChangedFile(graph, 'index.ts')).toEqual({
      kind: 'ambiguous',
      candidates: ['src/a/index.ts', 'src/b/index.ts'],
    });
    expect(findChangedFile(graph, '')).toEqual({ kind: 'none' });
  });
});

describe('fileRole', () => {
  it('classifies tests, types, source, and other files like the server', () => {
    expect(fileRole('src/__tests__/a.ts')).toBe('test');
    expect(fileRole('src/a.spec.tsx')).toBe('test');
    expect(fileRole('tests/test_a.py')).toBe('test');
    expect(fileRole('src/types.ts')).toBe('types');
    expect(fileRole('src/a.d.ts')).toBe('types');
    expect(fileRole('src/a.ts')).toBe('source');
    expect(fileRole('README.md')).toBe('other');
  });
});

describe('large folders', () => {
  it('builds the graph and suggestions for 10,000 files quickly', () => {
    const files = Array.from({ length: 10_000 }, (_, i) => {
      const pkg = `pkg${i % 50}`;
      const imports = [
        { specifier: './shared', line: 1, kind: 'static' as const, status: 'resolved' as const, target: `${pkg}/shared.ts` },
        { specifier: '../hub', line: 2, kind: 'static' as const, status: 'resolved' as const, target: 'hub.ts' },
      ]; // prettier-ignore
      return {
        path: `${pkg}/m${i}.ts`,
        language: 'typescript',
        bytes: 100,
        chars: 100,
        lines: 3,
        overContextLimit: false,
        secrets: [],
        imports,
        computedImports: [],
      };
    });
    const result: ScanResult = {
      rootName: 'big',
      files: [
        ...files,
        ...Array.from({ length: 50 }, (_, i) => ({ ...files[0]!, path: `pkg${i}/shared.ts`, imports: [] })), // prettier-ignore
        { ...files[0]!, path: 'hub.ts', imports: [] },
      ],
      excluded: [],
      gitignoreFiles: 0,
      truncated: false,
      stats: { entries: 0, bytesRead: 0, durationMs: 0 },
    };
    // Fastest of three runs: other test files compete for the CPU, which only ever slows a run
    // down, so the minimum still catches a real regression without failing under load.
    let fastest = Infinity;
    let suggestions = suggestRelatedFiles(buildDependencyGraph(result), { path: 'hub.ts' });
    for (let run = 0; run < 3 && fastest >= 1500; run++) {
      const started = performance.now();
      suggestions = suggestRelatedFiles(buildDependencyGraph(result), { path: 'hub.ts' });
      fastest = Math.min(fastest, performance.now() - started);
    }
    // Every file imports the hub: 10,000 direct importers; step two explores only the strongest.
    expect(suggestions.suggestions.filter((s) => s.step === 1)).toHaveLength(10_000);
    expect(suggestions.limited).toBe(true);
    expect(fastest).toBeLessThan(1500);
  });
});
