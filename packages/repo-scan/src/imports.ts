/**
 * Lightweight import extraction for JavaScript, TypeScript, and Python. It is
 * deliberately simple (no full parser): comments and string contents are masked
 * first, so `import` text inside a comment, docstring, or string is never
 * mistaken for an import. Imports whose path is computed at run time cannot be
 * followed and are reported as `computed`, never guessed.
 */

export type ImportKind =
  /** `import … from 'x'`, `import 'x'`, `export … from 'x'`, Python `import` / `from … import`. */
  | 'static'
  /** `import type …` / `export type … from` (TypeScript): types only. */
  | 'type'
  /** `require('x')`, `import x = require('x')`. */
  | 'require'
  /** `import('x')`. */
  | 'dynamic';

export interface ImportRef {
  /** As written: `./price`, `react`, `..models.user`, `.`. */
  specifier: string;
  /** 1-based line of the import. */
  line: number;
  kind: ImportKind;
  /** Python `from x import a, b`: the imported names, which may be submodules of `x`. */
  names?: string[];
}

/** An import whose path is computed at run time (`require(name)`, `import_module(x)`). */
export interface ComputedImport {
  line: number;
  /** Short description of the code, e.g. `require(…)`. */
  form: string;
}

export interface ParsedImports {
  imports: ImportRef[];
  computed: ComputedImport[];
}

export type ImportLanguage = 'javascript' | 'typescript' | 'python';

/** Languages whose imports are detected. Everything else has no dependency information. */
export function importLanguage(language: string | null): ImportLanguage | null {
  return language === 'javascript' || language === 'typescript' || language === 'python'
    ? language
    : null;
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

function lineAt(starts: readonly number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if ((starts[mid] ?? 0) <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

/** Source with comments and string contents blanked (same length), plus each string's value by its opening-quote offset. */
interface Masked {
  code: string;
  strings: Map<number, string>;
}

const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'typeof',
  'case',
  'do',
  'else',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'instanceof',
  'yield',
  'await',
]);

/**
 * Masks JavaScript/TypeScript. Template literals with `${…}` keep their
 * expressions as code. Quoted strings end at a line break, so apostrophes in
 * JSX text can only hide the rest of their own line.
 */
function maskJs(text: string): Masked {
  const out = text.split('');
  const strings = new Map<number, string>();
  const blank = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (out[i] !== '\n') out[i] = ' ';
  };
  /** Brace depth per open `${`, innermost last. */
  const templateDepths: number[] = [];
  let lastSignificant = '';
  let lastWord = '';
  let i = 0;

  const readTemplate = (start: number) => {
    // `start` is just after a backtick or `}` closing an expression.
    let value = '';
    let j = start;
    while (j < text.length) {
      const ch = text[j];
      if (ch === '\\') {
        value += text[j + 1] ?? '';
        j += 2;
        continue;
      }
      if (ch === '`') {
        blank(start, j);
        return { end: j + 1, value, closed: true as const };
      }
      if (ch === '$' && text[j + 1] === '{') {
        blank(start, j);
        return { end: j + 2, value, closed: false as const };
      }
      value += ch;
      j++;
    }
    blank(start, j);
    return { end: j, value, closed: true as const };
  };

  while (i < text.length) {
    const ch = text[i] ?? '';
    const next = text[i + 1];
    if (ch === '/' && next === '/') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      let value = '';
      while (j < text.length && text[j] !== ch && text[j] !== '\n') {
        if (text[j] === '\\') {
          value += text[j + 1] ?? '';
          j += 2;
        } else value += text[j++] ?? '';
      }
      blank(i + 1, Math.min(j, text.length));
      strings.set(i, value);
      i = text[j] === ch ? j + 1 : j;
      lastSignificant = ch;
      lastWord = '';
      continue;
    }
    if (ch === '`') {
      const part = readTemplate(i + 1);
      if (part.closed) strings.set(i, part.value);
      else templateDepths.push(0);
      i = part.end;
      lastSignificant = '`';
      lastWord = '';
      continue;
    }
    const depth = templateDepths.at(-1);
    if (ch === '{' && depth !== undefined) {
      templateDepths[templateDepths.length - 1] = depth + 1;
    } else if (ch === '}' && depth !== undefined) {
      if (depth === 0) {
        templateDepths.pop();
        const part = readTemplate(i + 1);
        if (!part.closed) templateDepths.push(0);
        i = part.end;
        lastSignificant = '`';
        lastWord = '';
        continue;
      }
      templateDepths[templateDepths.length - 1] = depth - 1;
    }
    if (ch === '/') {
      const regexAllowed =
        lastSignificant === '' ||
        '(,=:[!&|?{};+-*%<>~^'.includes(lastSignificant) ||
        REGEX_PREFIX_KEYWORDS.has(lastWord);
      if (regexAllowed) {
        let j = i + 1;
        let inClass = false;
        while (j < text.length && text[j] !== '\n') {
          const c = text[j];
          if (c === '\\') j += 2;
          else {
            if (c === '[') inClass = true;
            else if (c === ']') inClass = false;
            else if (c === '/' && !inClass) break;
            j++;
          }
        }
        blank(i + 1, j);
        i = j + 1;
        lastSignificant = '/';
        lastWord = '';
        continue;
      }
    }
    if (/[\w$]/.test(ch)) {
      let j = i;
      while (j < text.length && /[\w$]/.test(text[j] ?? '')) j++;
      lastWord = text.slice(i, j);
      lastSignificant = 'a';
      i = j;
      continue;
    }
    if (!/\s/.test(ch)) {
      lastSignificant = ch;
      lastWord = '';
    }
    i++;
  }
  return { code: out.join(''), strings };
}

/** Matches an opening quote in masked code and returns its string value. */
const QUOTE = `(['"\`])`;

const JS_PATTERNS: readonly { pattern: RegExp; kind: ImportKind | 'type-or-static' }[] = [
  // import x from 'a' · import {a,\n b} from "a" · import * as n from 'a' · import type T from 'a'
  {
    pattern: new RegExp(
      String.raw`(?<![\w$.])import\s+(type\s+)?(?:[\w$]+\s*,?\s*)?(?:\*\s*as\s+[\w$]+|\{[^}]*\})?\s*from\s*${QUOTE}`,
      'g',
    ),
    kind: 'type-or-static',
  },
  // import 'side-effect'
  { pattern: new RegExp(String.raw`(?<![\w$.])import\s*${QUOTE}`, 'g'), kind: 'static' },
  // export * from 'a' · export * as n from 'a' · export { a } from 'a' · export type { T } from 'a'
  {
    pattern: new RegExp(
      String.raw`(?<![\w$.])export\s+(type\s+)?(?:\*\s*(?:as\s+[\w$]+\s*)?|\{[^}]*\}\s*)from\s*${QUOTE}`,
      'g',
    ),
    kind: 'type-or-static',
  },
  // require('a') · import x = require('a')
  { pattern: new RegExp(String.raw`(?<![\w$.])require\s*\(\s*${QUOTE}`, 'g'), kind: 'require' },
  // import('a')
  { pattern: new RegExp(String.raw`(?<![\w$.])import\s*\(\s*${QUOTE}`, 'g'), kind: 'dynamic' },
];

const JS_COMPUTED: readonly { pattern: RegExp; form: string }[] = [
  { pattern: /(?<![\w$.])require\s*\(\s*(?![\s'"`)])/g, form: 'require(…)' },
  { pattern: /(?<![\w$.])import\s*\(\s*(?![\s'"`)])/g, form: 'import(…)' },
];

export function parseJsImports(text: string): ParsedImports {
  const { code, strings } = maskJs(text);
  const starts = lineStarts(text);
  const imports: ImportRef[] = [];
  const seen = new Set<string>();
  for (const { pattern, kind } of JS_PATTERNS) {
    for (const match of code.matchAll(pattern)) {
      const quoteAt = (match.index ?? 0) + match[0].length - 1;
      const specifier = strings.get(quoteAt);
      if (specifier === undefined || specifier.trim() === '') continue;
      const line = lineAt(starts, match.index ?? 0);
      const resolvedKind: ImportKind =
        kind === 'type-or-static' ? (match[1] ? 'type' : 'static') : kind;
      const key = `${specifier}\0${line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      imports.push({ specifier, line, kind: resolvedKind });
    }
  }
  const computed: ComputedImport[] = [];
  for (const { pattern, form } of JS_COMPUTED) {
    for (const match of code.matchAll(pattern)) {
      computed.push({ line: lineAt(starts, match.index ?? 0), form });
    }
  }
  // A template literal with `${…}` is computed too: its opening quote has no string value.
  for (const match of code.matchAll(/(?<![\w$.])(require|import)\s*\(\s*`/g)) {
    const quoteAt = (match.index ?? 0) + match[0].length - 1;
    if (!strings.has(quoteAt)) {
      computed.push({ line: lineAt(starts, match.index ?? 0), form: `${match[1] ?? ''}(\`…\`)` });
    }
  }
  imports.sort((a, b) => a.line - b.line);
  computed.sort((a, b) => a.line - b.line);
  return { imports, computed };
}

/** Masks Python comments and strings (including triple-quoted and prefixed strings). */
function maskPython(text: string): string {
  const out = text.split('');
  const blank = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (out[i] !== '\n') out[i] = ' ';
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '#') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const triple = text.startsWith(ch.repeat(3), i);
      const quote = triple ? ch.repeat(3) : ch;
      let j = i + quote.length;
      while (j < text.length) {
        if (text[j] === '\\') {
          j += 2;
          continue;
        }
        if (text.startsWith(quote, j)) break;
        if (!triple && text[j] === '\n') break;
        j++;
      }
      const end = Math.min(text.length, text.startsWith(quote, j) ? j + quote.length : j);
      blank(i, end);
      i = end;
      continue;
    }
    i++;
  }
  return out.join('');
}

const PY_COMPUTED = /(?<![\w.])(?:importlib\.)?(import_module|__import__)\s*\(/g;
const PY_NAME = /^[A-Za-z_]\w*$/;
const PY_MODULE = /^\.*(?:[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)?$/;

export function parsePythonImports(text: string): ParsedImports {
  const code = maskPython(text);
  const lines = code.split('\n');
  const imports: ImportRef[] = [];
  const computed: ComputedImport[] = [];

  for (let index = 0; index < lines.length; index++) {
    const lineNumber = index + 1;
    let statement = lines[index] ?? '';
    for (const match of statement.matchAll(PY_COMPUTED)) {
      computed.push({ line: lineNumber, form: `${match[1] ?? ''}(…)` });
    }
    const trimmed = statement.trim();
    if (!/^(import|from)\s/.test(trimmed)) continue;
    // Join continuation lines: a trailing backslash, or an open parenthesis.
    while (
      (statement.trimEnd().endsWith('\\') ||
        (statement.split('(').length > statement.split(')').length && index + 1 < lines.length)) &&
      index + 1 < lines.length
    ) {
      statement = `${statement.trimEnd().replace(/\\$/, '')} ${lines[++index] ?? ''}`;
    }
    const flat = statement.replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
    // Several statements on one line: `import os; import x`.
    for (const part of flat.split(';')) {
      const piece = part.trim();
      const from = /^from\s+(\S+)\s+import\s+(.+)$/.exec(piece);
      if (from) {
        const module = from[1] ?? '';
        if (!PY_MODULE.test(module)) continue;
        const names = (from[2] ?? '')
          .split(',')
          .map(
            (name) =>
              name
                .trim()
                .split(/\s+as\s+/)[0]
                ?.trim() ?? '',
          )
          .filter((name) => PY_NAME.test(name));
        imports.push({ specifier: module, line: lineNumber, kind: 'static', names });
        continue;
      }
      const plain = /^import\s+(.+)$/.exec(piece);
      if (!plain) continue;
      for (const item of (plain[1] ?? '').split(',')) {
        const module =
          item
            .trim()
            .split(/\s+as\s+/)[0]
            ?.trim() ?? '';
        if (module && !module.startsWith('.') && PY_MODULE.test(module)) {
          imports.push({ specifier: module, line: lineNumber, kind: 'static' });
        }
      }
    }
  }
  return { imports, computed };
}

/** Imports of a file in a supported language; empty for any other language. */
export function parseImports(language: string | null, text: string): ParsedImports {
  const kind = importLanguage(language);
  if (kind === 'python') return parsePythonImports(text);
  if (kind) return parseJsImports(text);
  return { imports: [], computed: [] };
}
