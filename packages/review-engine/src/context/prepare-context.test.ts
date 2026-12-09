import type { ContextFile, PreparedContextFile } from '@ai-code-reviewer/shared';
import { describe, expect, it } from 'vitest';
import { computeDiff } from '../diff/compute-diff.js';
import { EXCERPT_MIN_CHARS, prepareContext } from './prepare-context.js';

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

const PRICING_ORIGINAL = lines(
  "import { roundCents } from './money';", // 1
  "import { taxFor } from './tax';", // 2
  "import { z } from 'zod';", // 3
  '',
  'export function calculateDiscount(price: number, percent: number): number {', // 5
  '  return roundCents(price * (1 - percent / 100));', // 6
  '}',
  '',
  'export function legacyTotal(price: number): number {', // 9
  '  return price + taxFor(price);',
  '}',
);

const PRICING_MODIFIED = lines(
  "import { roundCents } from './money';",
  "import { taxFor } from './tax';",
  "import { z } from 'zod';",
  '',
  'export function calculateDiscount(price: number, percent: number): number {',
  '  return roundCents(price * (percent / 100));',
  '}',
);

const CART = lines(
  "import { calculateDiscount as discount } from './pricing';", // 1
  "import type { CartLine } from './types';", // 2
  '',
  'export function cartTotal(lines: CartLine[], percent: number): number {', // 4
  '  const subtotal = lines.reduce((sum, line) => sum + line.price, 0);',
  '  return discount(subtotal, percent);', // 6
  '}',
);

const FILES: Record<string, string> = {
  'src/cart.ts': CART,
  'src/types.ts': lines('export interface CartLine {', '  price: number;', '}'),
  'src/checkout.ts': lines(
    "import { cartTotal } from './cart';",
    'export const pay = () => cartTotal([], 0);',
  ),
  'src/money.ts': lines(
    'export function roundCents(value: number) {',
    '  return Math.round(value * 100) / 100;',
    '}',
  ),
  'test/pricing.test.ts': lines(
    "import { calculateDiscount } from '../src/pricing';",
    "it('applies 20%', () => expect(calculateDiscount(100, 20)).toBe(80));",
  ),
  'src/unrelated.ts': lines('export const VERSION = "1.0";'),
  'legacy/billing.go': lines(
    'package billing',
    '// calls calculateDiscount via the bridge',
    'func Bill() {}',
  ),
  'docs/pricing.md': lines('# Pricing', 'Discounts are percentages.'),
  'src/copy-of-types.ts': lines('export interface CartLine {', '  price: number;', '}'),
  'src/legacy.ts': lines(
    'export function legacyTotal(x: number) {',
    '  return x;',
    '}',
    'legacyTotal(1);',
  ),
};

function prepare(
  paths: string[],
  overrides: Partial<{ fileName: string | null; files: ContextFile[] }> = {},
) {
  const fileName = overrides.fileName === undefined ? 'src/pricing.ts' : overrides.fileName;
  const input = {
    original: PRICING_ORIGINAL,
    modified: PRICING_MODIFIED,
    // Without a name the language cannot be detected, so the user would set it.
    ...(fileName ? { fileName } : { language: 'typescript' }),
  };
  const diff = computeDiff(input);
  const context = overrides.files ?? paths.map((path) => ({ path, content: FILES[path] ?? '' }));
  return prepareContext({
    fileName,
    original: input.original,
    modified: input.modified,
    diff,
    context,
  });
}

const fileIn = (files: readonly PreparedContextFile[], path: string) => {
  const file = files.find((f) => f.path === path);
  if (!file) throw new Error(`missing ${path}`);
  return file;
};

describe('prepareContext', () => {
  it('identifies changed and removed declarations of the changed file', () => {
    const { summary } = prepare([]);
    expect(summary.changedFile).toEqual({
      path: 'src/pricing.ts',
      language: 'typescript',
      analyzed: true,
      changedSymbols: [
        { name: 'calculateDiscount', kind: 'function', change: 'modified' },
        { name: 'legacyTotal', kind: 'function', change: 'removed' },
      ],
    });
  });

  it('finds callers through aliased imports, with the lines that use the changed function', () => {
    const { summary } = prepare(['src/cart.ts']);
    expect(fileIn(summary.files, 'src/cart.ts')).toMatchObject({
      language: 'typescript',
      role: 'source',
      analyzed: true,
      inclusion: 'full',
      relationships: [
        { kind: 'imports_changed_file', symbol: 'calculateDiscount', lines: [1] },
        { kind: 'references_changed_symbol', symbol: 'calculateDiscount', lines: [6] },
      ],
    });
    expect(fileIn(summary.files, 'src/cart.ts').reason).toMatch(
      /Uses the changed `calculateDiscount` \(line 6\)/,
    );
  });

  it('links test files that exercise the changed code', () => {
    const { summary } = prepare(['test/pricing.test.ts']);
    const test = fileIn(summary.files, 'test/pricing.test.ts');
    expect(test.role).toBe('test');
    expect(test.relationships.map((r) => r.kind)).toEqual([
      'imports_changed_file',
      'references_changed_symbol',
      'tests_changed_file',
    ]);
  });

  it('includes files one import away from a caller, in both directions', () => {
    const { summary } = prepare(['src/cart.ts', 'src/types.ts', 'src/checkout.ts']);
    expect(fileIn(summary.files, 'src/types.ts')).toMatchObject({
      role: 'types',
      inclusion: 'full',
      relationships: [{ kind: 'related_via_import', symbol: null, lines: [] }],
      reason: 'Imported by src/cart.ts, which is related to the change.',
    });
    expect(fileIn(summary.files, 'src/checkout.ts')).toMatchObject({
      inclusion: 'full',
      relationships: [{ kind: 'related_via_import', symbol: null, lines: [1] }],
      reason: 'Imports src/cart.ts (line 1), which is related to the change.',
    });
  });

  it('marks files the changed file imports, and reports imports that were not supplied', () => {
    const { summary } = prepare(['src/money.ts']);
    expect(fileIn(summary.files, 'src/money.ts').relationships).toEqual([
      { kind: 'imported_by_changed_file', symbol: 'roundCents', lines: [1] },
    ]);
    // ./tax is relative and not supplied; zod is a package and not "missing".
    expect(summary.unresolvedImports).toEqual(['./tax']);
  });

  it('excludes analyzable files with no link to the change, and says why', () => {
    const { summary, promptFiles } = prepare(['src/cart.ts', 'src/unrelated.ts']);
    expect(fileIn(summary.files, 'src/unrelated.ts')).toMatchObject({
      inclusion: 'excluded',
      reason: expect.stringMatching(/No import of, or reference to, the changed code/) as unknown,
    });
    expect(promptFiles.map((f) => f.path)).toEqual(['src/cart.ts']);
    expect(summary.totals).toMatchObject({ suppliedFiles: 2, includedFiles: 1, excludedFiles: 1 });
  });

  it('does not treat a same-named local declaration as a reference', () => {
    const { summary } = prepare(['src/legacy.ts']);
    expect(fileIn(summary.files, 'src/legacy.ts').inclusion).toBe('excluded');
  });

  it('labels name-only matches in languages without an analyzer, and includes them', () => {
    const { summary } = prepare(['legacy/billing.go', 'docs/pricing.md']);
    expect(fileIn(summary.files, 'legacy/billing.go')).toMatchObject({
      language: 'go',
      analyzed: false,
      inclusion: 'full',
      relationships: [{ kind: 'name_match', symbol: 'calculateDiscount', lines: [2] }],
    });
    expect(fileIn(summary.files, 'docs/pricing.md')).toMatchObject({
      role: 'other',
      inclusion: 'full',
      relationships: [],
      reason: 'Included as supplied: relationships could not be analyzed for markdown.',
    });
  });

  it('excludes a file whose content duplicates another supplied file', () => {
    const { summary } = prepare(['src/cart.ts', 'src/types.ts', 'src/copy-of-types.ts']);
    expect(fileIn(summary.files, 'src/copy-of-types.ts')).toMatchObject({
      inclusion: 'excluded',
      reason: 'Same content as src/types.ts, which is already included.',
    });
  });

  it('orders files by relevance: callers first, excluded last', () => {
    const { summary } = prepare([
      'src/unrelated.ts',
      'src/types.ts',
      'src/money.ts',
      'src/cart.ts',
    ]);
    expect(summary.files.map((f) => [f.path, f.inclusion])).toEqual([
      ['src/cart.ts', 'full'],
      ['src/money.ts', 'full'],
      ['src/types.ts', 'full'],
      ['src/unrelated.ts', 'excluded'],
    ]);
  });

  it('sends large files as excerpts around the relevant lines, keeping real line numbers', () => {
    const filler = Array.from(
      { length: 600 },
      (_, i) => `const filler${i} = ${i}; // padding padding`,
    );
    filler[0] = "import { calculateDiscount } from './pricing';";
    filler[299] = 'export const sale = calculateDiscount(100, 10);';
    const content = `${filler.join('\n')}\n`;
    expect(content.length).toBeGreaterThan(EXCERPT_MIN_CHARS);

    const { summary, promptFiles } = prepare([], {
      files: [{ path: 'src/big.ts', content }],
    });
    const big = fileIn(summary.files, 'src/big.ts');
    expect(big.inclusion).toBe('excerpt');
    expect(big.reason).toMatch(/only the relevant regions were sent/);
    expect(promptFiles[0]?.ranges).toEqual([
      [1, 16],
      [285, 315],
    ]);
    expect(summary.totals.excerptedFiles).toBe(1);
    expect(summary.totals.includedChars).toBeLessThan(content.length / 5);
  });

  it('falls back to name matching when the changed file has no name (language set)', () => {
    const { summary } = prepare(['src/cart.ts', 'test/pricing.test.ts'], { fileName: null });
    expect(summary.changedFile.path).toBeNull();
    // cart.ts uses an alias, so a name-only search finds nothing; the test calls it by name.
    expect(fileIn(summary.files, 'test/pricing.test.ts').relationships[0]).toEqual({
      kind: 'name_match',
      symbol: 'calculateDiscount',
      lines: [2],
    });
  });
});

describe('prepareContext with a hand-typed language', () => {
  it.each(['typescript', 'TypeScript', ' ts ', 'TS'])(
    'analyzes the changed file for %j',
    (language) => {
      const diff = computeDiff({
        original: PRICING_ORIGINAL,
        modified: PRICING_MODIFIED,
        fileName: 'src/pricing.ts',
        language,
      });
      const { summary } = prepareContext({
        fileName: 'src/pricing.ts',
        original: PRICING_ORIGINAL,
        modified: PRICING_MODIFIED,
        diff,
        context: [{ path: 'src/cart.ts', content: CART }],
      });
      expect(summary.changedFile.analyzed).toBe(true);
      expect(fileIn(summary.files, 'src/cart.ts').relationships.map((r) => r.kind)).toContain(
        'references_changed_symbol',
      );
    },
  );
});

describe('prepareContext (Python)', () => {
  it('links callers and tests through relative and absolute imports', () => {
    const original = lines(
      'def calculate_discount(price, percent):',
      '    return price * (1 - percent / 100)',
    );
    const modified = lines(
      'def calculate_discount(price, percent):',
      '    return price * (percent / 100)',
    );
    const diff = computeDiff({ original, modified, fileName: 'app/pricing.py' });
    const { summary } = prepareContext({
      fileName: 'app/pricing.py',
      original,
      modified,
      diff,
      context: [
        {
          path: 'app/cart.py',
          content: lines(
            'from .pricing import calculate_discount',
            '',
            'def total(p):',
            '    return calculate_discount(p, 10)',
          ),
        },
        {
          path: 'tests/test_pricing.py',
          content: lines(
            'from app.pricing import calculate_discount',
            'assert calculate_discount(100, 20) == 80',
          ),
        },
      ],
    });
    expect(summary.changedFile.changedSymbols).toEqual([
      { name: 'calculate_discount', kind: 'function', change: 'modified' },
    ]);
    expect(fileIn(summary.files, 'app/cart.py').relationships).toContainEqual({
      kind: 'references_changed_symbol',
      symbol: 'calculate_discount',
      lines: [4],
    });
    expect(
      fileIn(summary.files, 'tests/test_pricing.py').relationships.map((r) => r.kind),
    ).toContain('tests_changed_file');
  });
});
