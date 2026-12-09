import type { HighlighterCore, LanguageInput } from 'shiki/core';

/** One syntax token with its colour in each theme; CSS picks the active one. */
export interface Token {
  content: string;
  dark: string | undefined;
  light: string | undefined;
}

/**
 * Highlighting is skipped above this size: the JavaScript regex engine runs on
 * the main thread, and plain text is better than a frozen page.
 */
export const MAX_HIGHLIGHT_LINES = 3_000;

type LangLoader = () => LanguageInput;

/**
 * Grammars for the languages `detectLanguage` reports, each loaded on first use.
 * Static import paths let the bundler split every grammar into its own chunk.
 */
const GRAMMARS: Readonly<Record<string, { id: string; load: LangLoader }>> = {
  typescript: { id: 'typescript', load: () => import('shiki/langs/typescript.mjs') },
  tsx: { id: 'tsx', load: () => import('shiki/langs/tsx.mjs') },
  javascript: { id: 'javascript', load: () => import('shiki/langs/javascript.mjs') },
  jsx: { id: 'jsx', load: () => import('shiki/langs/jsx.mjs') },
  python: { id: 'python', load: () => import('shiki/langs/python.mjs') },
  go: { id: 'go', load: () => import('shiki/langs/go.mjs') },
  rust: { id: 'rust', load: () => import('shiki/langs/rust.mjs') },
  java: { id: 'java', load: () => import('shiki/langs/java.mjs') },
  kotlin: { id: 'kotlin', load: () => import('shiki/langs/kotlin.mjs') },
  swift: { id: 'swift', load: () => import('shiki/langs/swift.mjs') },
  ruby: { id: 'ruby', load: () => import('shiki/langs/ruby.mjs') },
  php: { id: 'php', load: () => import('shiki/langs/php.mjs') },
  csharp: { id: 'csharp', load: () => import('shiki/langs/csharp.mjs') },
  c: { id: 'c', load: () => import('shiki/langs/c.mjs') },
  cpp: { id: 'cpp', load: () => import('shiki/langs/cpp.mjs') },
  dart: { id: 'dart', load: () => import('shiki/langs/dart.mjs') },
  scala: { id: 'scala', load: () => import('shiki/langs/scala.mjs') },
  sql: { id: 'sql', load: () => import('shiki/langs/sql.mjs') },
  shell: { id: 'shellscript', load: () => import('shiki/langs/shellscript.mjs') },
  html: { id: 'html', load: () => import('shiki/langs/html.mjs') },
  css: { id: 'css', load: () => import('shiki/langs/css.mjs') },
  scss: { id: 'scss', load: () => import('shiki/langs/scss.mjs') },
  json: { id: 'json', load: () => import('shiki/langs/json.mjs') },
  yaml: { id: 'yaml', load: () => import('shiki/langs/yaml.mjs') },
  toml: { id: 'toml', load: () => import('shiki/langs/toml.mjs') },
  xml: { id: 'xml', load: () => import('shiki/langs/xml.mjs') },
  markdown: { id: 'markdown', load: () => import('shiki/langs/markdown.mjs') },
  graphql: { id: 'graphql', load: () => import('shiki/langs/graphql.mjs') },
  protobuf: { id: 'proto', load: () => import('shiki/langs/proto.mjs') },
  vue: { id: 'vue', load: () => import('shiki/langs/vue.mjs') },
  svelte: { id: 'svelte', load: () => import('shiki/langs/svelte.mjs') },
  dockerfile: { id: 'docker', load: () => import('shiki/langs/docker.mjs') },
  makefile: { id: 'make', load: () => import('shiki/langs/make.mjs') },
};

/** The grammar key for a detected language; `.tsx`/`.jsx` files get the JSX-aware grammar. */
export function grammarFor(language: string | null, fileName: string | null): string | null {
  if (!language) return null;
  const key = language.trim().toLowerCase();
  const lowerName = fileName?.toLowerCase() ?? '';
  if (key === 'typescript' && lowerName.endsWith('.tsx')) return 'tsx';
  if (key === 'javascript' && lowerName.endsWith('.jsx')) return 'jsx';
  return key in GRAMMARS ? key : null;
}

let core: Promise<HighlighterCore> | null = null;
const loaded = new Map<string, Promise<void>>();

function highlighterCore(): Promise<HighlighterCore> {
  core ??= (async () => {
    const [{ createHighlighterCore }, { createJavaScriptRegexEngine }] = await Promise.all([
      import('shiki/core'),
      import('shiki/engine/javascript'),
    ]);
    return createHighlighterCore({
      engine: createJavaScriptRegexEngine(),
      themes: [
        import('shiki/themes/github-dark-default.mjs'),
        import('shiki/themes/github-light-default.mjs'),
      ],
      langs: [],
    });
  })();
  return core;
}

/** Tokens per line for `code`, loading Shiki and the grammar on first use. */
export async function highlight(code: string, grammar: string): Promise<Token[][]> {
  const entry = GRAMMARS[grammar];
  if (!entry) throw new Error(`No grammar for ${grammar}`);
  const highlighter = await highlighterCore();
  let ready = loaded.get(grammar);
  if (!ready) {
    ready = highlighter.loadLanguage(entry.load());
    loaded.set(grammar, ready);
  }
  await ready;
  return highlighter
    .codeToTokensWithThemes(code, {
      lang: entry.id,
      themes: { dark: 'github-dark-default', light: 'github-light-default' },
    })
    .map((line) =>
      line.map((token) => ({
        content: token.content,
        dark: token.variants.dark?.color,
        light: token.variants.light?.color,
      })),
    );
}
