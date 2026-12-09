import { describe, expect, it } from 'vitest';
import { analyzeFile, findWordLines } from './analyze-file.js';
import { analyzePython } from './analyze-python.js';
import { analyzeTypeScript } from './analyze-typescript.js';

const ts = (lines: string[]) => lines.join('\n');

describe('analyzeTypeScript', () => {
  it('collects ES imports with local aliases, re-exports, require, and dynamic import', () => {
    const analysis = analyzeTypeScript(
      'src/cart.ts',
      ts([
        "import Default, { a, b as bee } from './one';",
        "import * as ns from '../two.js';",
        "import './side-effect';",
        "export { c } from './three';",
        "export * from './four';",
        "const lib = require('./five');",
        "const { d, e: eee } = require('./six');",
        "const lazy = () => import('./seven');",
        "import type { T } from './types';",
      ]),
    );
    expect(analysis.imports).toEqual([
      {
        specifier: './one',
        bindings: [
          { imported: 'default', local: 'Default' },
          { imported: 'a', local: 'a' },
          { imported: 'b', local: 'bee' },
        ],
        line: 1,
      },
      { specifier: '../two.js', bindings: [{ imported: '*', local: 'ns' }], line: 2 },
      { specifier: './side-effect', bindings: [], line: 3 },
      { specifier: './three', bindings: [{ imported: 'c', local: 'c' }], line: 4 },
      { specifier: './four', bindings: [{ imported: '*', local: '*' }], line: 5 },
      { specifier: './types', bindings: [{ imported: 'T', local: 'T' }], line: 9 },
      { specifier: './five', bindings: [{ imported: '*', local: 'lib' }], line: 6 },
      {
        specifier: './six',
        bindings: [
          { imported: 'd', local: 'd' },
          { imported: 'e', local: 'eee' },
        ],
        line: 7,
      },
      { specifier: './seven', bindings: [{ imported: '*', local: '*' }], line: 8 },
    ]);
  });

  it('collects declarations with line ranges and export status', () => {
    const analysis = analyzeTypeScript(
      'src/price.ts',
      ts([
        'export function total(items: number[]) {', // 1
        '  return items.length;',
        '}',
        'const helper = (x: number) => x * 2;', // 4
        'export interface Priced {', // 5
        '  price: number;',
        '}',
        'export type Id = string;', // 8
        'export class Cart {', // 9
        '  sum() {',
        '    return 1;',
        '  }',
        '  private fee = () => 2;',
        '}',
        'enum Mode { A }', // 15
        'const LIMIT = 10;', // 16
        'export { helper };',
      ]),
    );
    expect(
      analysis.declarations.map((d) => [d.name, d.kind, d.startLine, d.endLine, d.exported]),
    ).toEqual([
      ['total', 'function', 1, 3, true],
      ['helper', 'function', 4, 4, true],
      ['Priced', 'interface', 5, 7, true],
      ['Id', 'type', 8, 8, true],
      ['Cart', 'class', 9, 14, true],
      ['sum', 'method', 10, 12, true],
      ['fee', 'method', 13, 13, true],
      ['Mode', 'enum', 15, 15, false],
      ['LIMIT', 'variable', 16, 16, false],
    ]);
  });

  it('records identifier usage by line, excluding declaration and import names', () => {
    const analysis = analyzeTypeScript(
      'a.ts',
      ts([
        "import { price } from './price';",
        'export function total() {',
        '  return price(1) + price(2);',
        '}',
        'total();',
      ]),
    );
    expect(analysis.references.get('price')).toEqual([3]);
    expect(analysis.references.get('total')).toEqual([5]);
  });

  it('counts lines like splitLines: CRLF is one break, U+2028 is not a break', () => {
    const analysis = analyzeTypeScript('a.js', 'const s = "a b";\r\nfoo();\r\n');
    expect(analysis.references.get('foo')).toEqual([2]);
  });

  it('recognizes CommonJS exports', () => {
    const analysis = analyzeTypeScript(
      'a.js',
      ts(['function a() {}', 'function b() {}', 'module.exports = { a };', 'exports.b = b;']),
    );
    expect(analysis.declarations.map((d) => [d.name, d.exported])).toEqual([
      ['a', true],
      ['b', true],
    ]);
  });

  it('parses JSX/TSX without failing', () => {
    const analysis = analyzeTypeScript(
      'Button.tsx',
      ts([
        "import { format } from './format';",
        'export const Button = () => <span>{format(1)}</span>;',
      ]),
    );
    expect(analysis.references.get('format')).toEqual([2]);
  });
});

describe('analyzePython', () => {
  it('collects imports, including parenthesized multi-line lists', () => {
    const analysis = analyzePython(
      ts([
        'import os, app.models as models',
        'from .pricing import calculate_discount as discount',
        'from ..core import (',
        '    load,',
        '    save as store,',
        ')',
        'from . import helpers',
      ]),
    );
    expect(analysis.imports).toEqual([
      { specifier: 'os', bindings: [{ imported: '*', local: 'os' }], line: 1 },
      { specifier: 'app.models', bindings: [{ imported: '*', local: 'models' }], line: 1 },
      {
        specifier: '.pricing',
        bindings: [{ imported: 'calculate_discount', local: 'discount' }],
        line: 2,
      },
      {
        specifier: '..core',
        bindings: [
          { imported: 'load', local: 'load' },
          { imported: 'save', local: 'store' },
        ],
        line: 3,
      },
      { specifier: '.', bindings: [{ imported: 'helpers', local: 'helpers' }], line: 7 },
    ]);
  });

  it('finds def/class blocks by indentation, methods, and top-level assignments', () => {
    const analysis = analyzePython(
      ts([
        'RATE = 0.2', // 1
        '',
        'def calculate(price):', // 3
        '    total = price * RATE',
        '',
        '    return total',
        '',
        'class Cart:', // 8
        '    def add(self, item):', // 9
        '        self.items.append(item)',
        '    async def _flush(self):', // 11
        '        pass',
        'print(calculate(1))', // 13
      ]),
    );
    expect(
      analysis.declarations.map((d) => [d.name, d.kind, d.startLine, d.endLine, d.exported]),
    ).toEqual([
      ['RATE', 'variable', 1, 1, true],
      ['calculate', 'function', 3, 6, true],
      ['Cart', 'class', 8, 12, true],
      ['add', 'method', 9, 10, true],
      ['_flush', 'method', 11, 12, false],
    ]);
    expect(analysis.references.get('calculate')).toEqual([13]);
  });

  it('ignores names inside strings, docstrings, and comments', () => {
    const analysis = analyzePython(
      ts([
        'def f():',
        '    """calculate is mentioned',
        '    in a docstring: calculate()"""',
        '    x = "calculate"  # calculate',
        '    return calculate(x)',
      ]),
    );
    expect(analysis.references.get('calculate')).toEqual([5]);
  });

  it('does not count names on import continuation lines as usages', () => {
    const analysis = analyzePython(ts(['from .p import (', '    total,', ')', 'total()']));
    expect(analysis.references.get('total')).toEqual([4]);
  });
});

describe('analyzeFile', () => {
  it('only analyzes JavaScript, TypeScript, and Python', () => {
    expect(analyzeFile('a.go', 'go', 'func main() {}').analyzed).toBe(false);
    expect(analyzeFile('a.ts', 'typescript', '').analyzed).toBe(true);
    expect(analyzeFile('a.py', 'python', '').analyzed).toBe(true);
  });
});

describe('findWordLines', () => {
  it('matches whole words only', () => {
    expect(findWordLines('total()\nsubtotal()\nx.total\n$total', 'total')).toEqual([1, 3]);
  });
});
