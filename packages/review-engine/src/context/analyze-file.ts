import { splitLines } from '../diff/split-lines.js';
import { analyzePython } from './analyze-python.js';
import { analyzeTypeScript } from './analyze-typescript.js';
import { NOT_ANALYZED } from './types.js';
import type { FileAnalysis } from './types.js';

/** Common ways users type an analyzed language in the Language field. */
const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  node: 'javascript',
  nodejs: 'javascript',
  py: 'python',
  python3: 'python',
};

/**
 * The language id the analyzers use for a detected or user-typed language:
 * `TypeScript`, `ts`, and `typescript` are all `typescript`. Other values are
 * returned lower-cased, unchanged otherwise.
 */
export function analysisLanguage(language: string | null): string | null {
  if (language === null) return null;
  const key = language.trim().toLowerCase();
  return LANGUAGE_ALIASES[key] ?? key;
}

export function analyzeFile(path: string, rawLanguage: string | null, text: string): FileAnalysis {
  const language = analysisLanguage(rawLanguage);
  if (language === 'typescript' || language === 'javascript') {
    return analyzeTypeScript(path, text);
  }
  if (language === 'python') return analyzePython(text);
  return NOT_ANALYZED;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Lines where `name` appears as a whole word. Used only for files whose
 * language has no analyzer, so matches may include comments and strings; the
 * resulting relationship is labelled as a name match, never as a confirmed usage.
 */
export function findWordLines(text: string, name: string): number[] {
  const pattern = new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`);
  const lines: number[] = [];
  splitLines(text).lines.forEach((line, index) => {
    if (pattern.test(line)) lines.push(index + 1);
  });
  return lines;
}
