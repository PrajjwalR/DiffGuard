import { describe, expect, it } from 'vitest';
import { parseImports, parseJsImports, parsePythonImports } from './imports.js';

const specs = (text: string) => parseJsImports(text).imports.map((ref) => ref.specifier);

describe('parseJsImports', () => {
  it('finds every static import and re-export form, with lines and kinds', () => {
    const { imports } = parseJsImports(
      [
        "import React from 'react';",
        'import { a, b } from "./ab";',
        "import * as ns from './ns';",
        "import def, { named } from './mixed';",
        "import './side-effect.css';",
        "import type { T } from './types';",
        "export * from './all';",
        "export * as grouped from './grouped';",
        "export { x } from './x';",
        "export type { Y } from './y';",
        "const fs = require('node:fs');",
        "import legacy = require('./legacy');",
        "const lazy = await import('./lazy');",
      ].join('\n'),
    );
    expect(imports.map((ref) => [ref.specifier, ref.line, ref.kind])).toEqual([
      ['react', 1, 'static'],
      ['./ab', 2, 'static'],
      ['./ns', 3, 'static'],
      ['./mixed', 4, 'static'],
      ['./side-effect.css', 5, 'static'],
      ['./types', 6, 'type'],
      ['./all', 7, 'static'],
      ['./grouped', 8, 'static'],
      ['./x', 9, 'static'],
      ['./y', 10, 'type'],
      ['node:fs', 11, 'require'],
      ['./legacy', 12, 'require'],
      ['./lazy', 13, 'dynamic'],
    ]);
  });

  it('handles imports spread over several lines', () => {
    const { imports } = parseJsImports(
      "import {\n  one,\n  two, // trailing comment\n} from './multi';\nexport {\n  three,\n} from './re';",
    );
    expect(imports.map((ref) => [ref.specifier, ref.line])).toEqual([
      ['./multi', 1],
      ['./re', 5],
    ]);
  });

  it('ignores import text inside comments, strings, templates, and regexes', () => {
    expect(
      specs(
        [
          "// import a from './commented';",
          "/* import b from './block';",
          "   require('./block-require') */",
          'const s = "import c from \'./in-string\'";',
          "const t = `require('./in-template')`;",
          "const r = /import d from '.\\/in-regex'/;",
          'expect(code).toContain("import e from \'./in-test-string\'");',
          "import real from './real';",
        ].join('\n'),
      ),
    ).toEqual(['./real']);
  });

  it('keeps code inside template expressions and survives JSX apostrophes', () => {
    expect(
      specs(
        [
          "const label = `${require('./inside-expression')}`;",
          "const view = <p>Don't panic</p>;",
          "import after from './after-jsx';",
        ].join('\n'),
      ),
    ).toEqual(['./inside-expression', './after-jsx']);
  });

  it('does not mistake property access or similar names for imports', () => {
    expect(
      specs(
        [
          "loader.import('./not-an-import');",
          "obj.require('./nope');",
          'const important = 1;',
          'const url = import.meta.url;',
          "myrequire('./nope');",
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  it('reports imports with computed paths instead of guessing', () => {
    const parsed = parseJsImports(
      'const m = require(name);\nconst n = await import(`./locales/${lang}.js`);\nimport(path);',
    );
    expect(parsed.imports).toEqual([]);
    expect(parsed.computed).toEqual([
      { line: 1, form: 'require(…)' },
      { line: 2, form: 'import(`…`)' },
      { line: 3, form: 'import(…)' },
    ]);
  });

  it('treats a template literal without expressions as a normal path', () => {
    expect(specs('const m = require(`./plain`);')).toEqual(['./plain']);
  });

  it('does not treat division as a regex', () => {
    expect(specs("const ratio = total / count; import x from './x'; const y = a / b;")).toEqual([
      './x',
    ]);
  });
});

describe('parsePythonImports', () => {
  const refs = (text: string) =>
    parsePythonImports(text).imports.map((ref) =>
      ref.names
        ? `${ref.specifier} [${ref.names.join(',')}]@${ref.line}`
        : `${ref.specifier}@${ref.line}`,
    );

  it('finds import and from-import forms', () => {
    expect(
      refs(
        [
          'import os',
          'import app.models.user as user_model, json',
          'from . import helpers',
          'from .pricing import total, tax as t',
          'from ..core.db import (',
          '    connect,',
          '    close,',
          ')',
          'from pkg import \\',
          '    mod',
          'import a; import b',
        ].join('\n'),
      ),
    ).toEqual([
      'os@1',
      'app.models.user@2',
      'json@2',
      '. [helpers]@3',
      '.pricing [total,tax]@4',
      '..core.db [connect,close]@5',
      'pkg [mod]@9',
      'a@11',
      'b@11',
    ]);
  });

  it('finds indented imports (inside functions or try blocks)', () => {
    expect(refs('def load():\n    import yaml\n    from .cfg import read\n')).toEqual([
      'yaml@2',
      '.cfg [read]@3',
    ]);
  });

  it('ignores imports inside comments, strings, and docstrings', () => {
    expect(
      refs(
        [
          '"""',
          'import not_this',
          'from nope import x',
          '"""',
          '# import commented',
          "text = 'import quoted'",
          "doc = '''from also_not import y'''",
          'import real',
        ].join('\n'),
      ),
    ).toEqual(['real@8']);
  });

  it('reports computed imports', () => {
    expect(
      parsePythonImports("mod = importlib.import_module(name)\nx = __import__('json')\n").computed,
    ).toEqual([
      { line: 1, form: 'import_module(…)' },
      { line: 2, form: '__import__(…)' },
    ]);
  });
});

describe('parseImports', () => {
  it('detects imports only for supported languages', () => {
    expect(parseImports('typescript', "import a from './a'").imports).toHaveLength(1);
    expect(parseImports('python', 'import a').imports).toHaveLength(1);
    expect(parseImports('go', 'import "fmt"').imports).toEqual([]);
    expect(parseImports(null, "import a from './a'").imports).toEqual([]);
  });
});
