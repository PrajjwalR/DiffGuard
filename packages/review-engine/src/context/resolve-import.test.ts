import { describe, expect, it } from 'vitest';
import { createResolver } from './resolve-import.js';

const PATHS = [
  'src/pricing.ts',
  'src/cart/index.ts',
  'src/utils/format.tsx',
  'lib/format.ts',
  'app/pricing.py',
  'app/core/__init__.py',
  'app/models/user.py',
];
const resolver = createResolver(PATHS);
const js = (importer: string | null, specifier: string) =>
  resolver.resolve(importer, 'typescript', specifier);
const py = (importer: string | null, specifier: string) =>
  resolver.resolve(importer, 'python', specifier);

describe('createResolver (JavaScript/TypeScript)', () => {
  it('resolves relative imports with or without extensions, and index files', () => {
    expect(js('src/checkout.ts', './pricing')).toEqual({
      kind: 'supplied',
      path: 'src/pricing.ts',
      viaSuffix: false,
    });
    expect(js('src/checkout.ts', './pricing.js')).toMatchObject({ path: 'src/pricing.ts' });
    expect(js('src/a/b.ts', '../cart')).toMatchObject({ path: 'src/cart/index.ts' });
    expect(js('src/a.ts', './utils/format')).toMatchObject({ path: 'src/utils/format.tsx' });
  });

  it('falls back to a unique suffix match when the importer path is unknown or differs', () => {
    expect(js(null, './pricing')).toEqual({
      kind: 'supplied',
      path: 'src/pricing.ts',
      viaSuffix: true,
    });
    expect(js('other/root/x.ts', '../cart')).toMatchObject({ path: 'src/cart/index.ts' });
  });

  it('does not guess when a suffix is ambiguous', () => {
    // Both src/utils/format.tsx and lib/format.ts end with "format".
    expect(js(null, './format')).toEqual({ kind: 'missing' });
  });

  it('resolves @/ and ~/ aliases by suffix', () => {
    expect(js('src/a.ts', '@/utils/format')).toMatchObject({ path: 'src/utils/format.tsx' });
    expect(js('src/a.ts', '~/pricing')).toMatchObject({ path: 'src/pricing.ts' });
  });

  it('reports unsupplied relative imports as missing and packages as external', () => {
    expect(js('src/a.ts', './tax')).toEqual({ kind: 'missing' });
    expect(js('src/a.ts', 'react')).toEqual({ kind: 'external' });
    expect(js('src/a.ts', '@scope/pkg')).toEqual({ kind: 'external' });
  });

  it('never resolves outside the supplied paths, even when climbing above the root', () => {
    expect(js('src/a.ts', '../../../../etc/passwd')).toEqual({ kind: 'missing' });
  });
});

describe('createResolver (Python)', () => {
  it('resolves relative imports from the importer package', () => {
    expect(py('app/cart.py', '.pricing')).toEqual({
      kind: 'supplied',
      path: 'app/pricing.py',
      viaSuffix: false,
    });
    expect(py('app/models/order.py', '..pricing')).toMatchObject({ path: 'app/pricing.py' });
    expect(py('app/cart.py', '.core')).toMatchObject({ path: 'app/core/__init__.py' });
  });

  it('resolves absolute imports of supplied modules and treats others as external', () => {
    expect(py('tests/test_pricing.py', 'app.pricing')).toMatchObject({ path: 'app/pricing.py' });
    expect(py('app/cart.py', 'os')).toEqual({ kind: 'external' });
  });

  it('reports unsupplied relative imports as missing', () => {
    expect(py('app/cart.py', '.tax')).toEqual({ kind: 'missing' });
  });
});

describe('createResolver (other languages)', () => {
  it('does not resolve imports it cannot analyze', () => {
    expect(resolver.resolve('main.go', 'go', './pricing')).toEqual({ kind: 'external' });
  });
});
