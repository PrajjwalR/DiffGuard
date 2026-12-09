/** Known file extensions (lower case, no dot) and their languages. */
export const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  pyi: 'python',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  swift: 'swift',
  rb: 'ruby',
  php: 'php',
  cs: 'csharp',
  c: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  dart: 'dart',
  scala: 'scala',
  sql: 'sql',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  html: 'html',
  css: 'css',
  scss: 'scss',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  xml: 'xml',
  md: 'markdown',
  graphql: 'graphql',
  gql: 'graphql',
  proto: 'protobuf',
  vue: 'vue',
  svelte: 'svelte',
};

const LANGUAGE_BY_FILE_NAME: Readonly<Record<string, string>> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
};

/**
 * Best-effort language detection from a file name. Returns `null` rather than
 * guessing when the extension is unknown or ambiguous (e.g. `.h`).
 */
export function detectLanguage(fileName: string): string | null {
  const baseName = fileName.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  const byName = LANGUAGE_BY_FILE_NAME[baseName];
  if (byName) return byName;

  const dot = baseName.lastIndexOf('.');
  if (dot <= 0 || dot === baseName.length - 1) return null;
  return LANGUAGE_BY_EXTENSION[baseName.slice(dot + 1)] ?? null;
}
