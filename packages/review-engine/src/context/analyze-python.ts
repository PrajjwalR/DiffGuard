import { splitLines } from '../diff/split-lines.js';
import type { Declaration, FileAnalysis, ImportRef } from './types.js';

const DEF = /^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)/;
const CLASS = /^(\s*)class\s+([A-Za-z_]\w*)/;
const ASSIGNMENT = /^([A-Za-z_]\w*)\s*(?::[^=]*)?=(?!=)/;
const IMPORT = /^\s*import\s+(.+)$/;
const FROM_IMPORT = /^\s*from\s+(\.*[\w.]*)\s+import\s+(.+)$/;
const IDENTIFIER = /[A-Za-z_]\w*/g;
const TRIPLE_QUOTE = /"""|'''/g;
const SINGLE_LINE_STRING = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;

const indentOf = (line: string) => line.length - line.trimStart().length;

/**
 * Removes string literals and comments so identifiers inside them are not
 * counted as usages. Tracks triple-quoted strings across lines. Approximate by
 * design: Python is analyzed with patterns, not a parser.
 */
function codeOnlyLines(lines: readonly string[]): string[] {
  let openQuote: string | null = null;
  return lines.map((line) => {
    let code = '';
    let rest = line;
    for (;;) {
      if (openQuote) {
        const close = rest.indexOf(openQuote);
        if (close === -1) return code;
        rest = rest.slice(close + 3);
        openQuote = null;
        continue;
      }
      TRIPLE_QUOTE.lastIndex = 0;
      const open = TRIPLE_QUOTE.exec(rest);
      const segment = open ? rest.slice(0, open.index) : rest;
      code += segment.replace(SINGLE_LINE_STRING, '""');
      if (!open) break;
      openQuote = open[0];
      rest = rest.slice(open.index + 3);
    }
    const hash = code.indexOf('#');
    return hash === -1 ? code : code.slice(0, hash);
  });
}

function parseImportNames(list: string): ImportRef['bindings'] {
  return list
    .replace(/[()\\]/g, ' ')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [imported = part, local] = part.split(/\s+as\s+/);
      return { imported: imported.trim(), local: (local ?? imported).trim() };
    });
}

/** Last line of the block that starts at `index` (0-based), by indentation. */
function blockEnd(lines: readonly string[], index: number, indent: number): number {
  let end = index;
  for (let i = index + 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.trim() === '') continue;
    if (indentOf(line) <= indent) break;
    end = i;
  }
  return end + 1;
}

/**
 * Pattern-based analysis of Python: `import`/`from … import` (including
 * parenthesized multi-line lists), `def`/`class` blocks by indentation,
 * top-level assignments, and identifier usage outside strings and comments.
 */
export function analyzePython(text: string): FileAnalysis {
  const { lines } = splitLines(text);
  const code = codeOnlyLines(lines);
  const imports: ImportRef[] = [];
  const declarations: Declaration[] = [];
  const declarationLines = new Map<number, string>();
  const classes: { name: string; indent: number; end: number }[] = [];
  /** Every line of an import statement, including continuation lines. */
  const importLines = new Set<number>();

  for (let i = 0; i < code.length; i++) {
    const line = code[i] ?? '';

    const fromImport = FROM_IMPORT.exec(line);
    const plainImport = fromImport ? null : IMPORT.exec(line);
    if (fromImport) {
      let names = fromImport[2] ?? '';
      // Parenthesized lists may continue on following lines.
      let j = i;
      while (names.includes('(') && !names.includes(')') && j + 1 < code.length) {
        j++;
        names += ` ${code[j] ?? ''}`;
      }
      imports.push({
        specifier: fromImport[1] ?? '',
        bindings: parseImportNames(names),
        line: i + 1,
      });
      for (let k = i; k <= j; k++) importLines.add(k + 1);
      i = j;
      continue;
    }
    if (plainImport) {
      for (const { imported, local } of parseImportNames(plainImport[1] ?? '')) {
        imports.push({
          specifier: imported,
          bindings: [{ imported: '*', local: local.split('.')[0] ?? local }],
          line: i + 1,
        });
      }
      importLines.add(i + 1);
      continue;
    }

    const def = DEF.exec(line) ?? CLASS.exec(line);
    if (def) {
      const indent = (def[1] ?? '').length;
      const name = def[2] ?? '';
      const isClass = line.trimStart().startsWith('class');
      const end = blockEnd(code, i, indent);
      const container = classes.find((c) => indent > c.indent && i + 1 <= c.end);
      declarations.push({
        name,
        kind: isClass ? 'class' : container ? 'method' : 'function',
        startLine: i + 1,
        endLine: end,
        exported:
          indent === 0 ? !name.startsWith('_') : container !== undefined && !name.startsWith('_'),
      });
      declarationLines.set(i + 1, name);
      if (isClass) classes.push({ name, indent, end });
      continue;
    }

    const assignment = indentOf(line) === 0 ? ASSIGNMENT.exec(line) : null;
    if (assignment?.[1]) {
      declarations.push({
        name: assignment[1],
        kind: 'variable',
        startLine: i + 1,
        endLine: i + 1,
        exported: !assignment[1].startsWith('_'),
      });
      declarationLines.set(i + 1, assignment[1]);
    }
  }

  const references = new Map<string, number[]>();
  code.forEach((line, index) => {
    const lineNumber = index + 1;
    if (importLines.has(lineNumber)) return;
    const declared = declarationLines.get(lineNumber);
    let skippedDeclaration = false;
    for (const match of line.matchAll(IDENTIFIER)) {
      const name = match[0];
      if (name === declared && !skippedDeclaration) {
        skippedDeclaration = true;
        continue;
      }
      const list = references.get(name) ?? [];
      if (list[list.length - 1] !== lineNumber) list.push(lineNumber);
      references.set(name, list);
    }
  });

  return { analyzed: true, imports, declarations, references };
}
