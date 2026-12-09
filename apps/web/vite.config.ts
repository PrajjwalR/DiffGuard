import react from '@vitejs/plugin-react';
import { defaultClientConditions, defaultServerConditions } from 'vite';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/** Budget for JavaScript every visitor downloads before the app starts (entry + static imports). */
const INITIAL_JS_BUDGET_KB = 500;

/**
 * Warns when the initial JavaScript exceeds its budget. Vite's own chunk-size
 * warning cannot tell lazy chunks from initial ones, and syntax grammars are
 * large by nature (C++ alone is ~780 kB) but load only when a file in that
 * language is shown, so its limit is raised for them below.
 */
function initialBundleBudget(limitKb: number): Plugin {
  return {
    name: 'initial-bundle-budget',
    apply: 'build',
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle).flatMap((item) => (item.type === 'chunk' ? [item] : []));
      const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
      const initial = new Set<string>();
      const visit = (fileName: string) => {
        const chunk = byName.get(fileName);
        if (!chunk || initial.has(fileName)) return;
        initial.add(fileName);
        chunk.imports.forEach(visit);
      };
      chunks
        .filter((chunk) => chunk.isEntry)
        .forEach((chunk) => {
          visit(chunk.fileName);
        });
      const bytes = [...initial].reduce(
        (sum, name) => sum + (byName.get(name)?.code.length ?? 0),
        0,
      );
      if (bytes > limitKb * 1024) {
        this.warn(
          `Initial JavaScript is ${Math.round(bytes / 1024)} kB, over the ${limitKb} kB budget. Lazy-load the new code or raise the budget deliberately.`,
        );
      }
    },
  };
}

// Workspace packages are consumed from TypeScript source (see docs/DECISIONS.md, ADR-005).
const sourceCondition = 'source';

export default defineConfig({
  plugins: [react(), initialBundleBudget(INITIAL_JS_BUDGET_KB)],
  build: {
    // Only lazily loaded grammar chunks come near this; initial code is checked by the budget above.
    chunkSizeWarningLimit: 1000,
    // Fonts are never inlined as data: URIs, so the CSP can keep `font-src 'self'` (ADR-058).
    assetsInlineLimit: (filePath) => (/\.woff2?$/.test(filePath) ? false : undefined),
  },
  // Module workers can split code: Git support (Phase 6) loads only on the first Git request.
  worker: { format: 'es' },
  resolve: { conditions: [sourceCondition, ...defaultClientConditions] },
  ssr: { resolve: { conditions: [sourceCondition, ...defaultServerConditions] } },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  },
  server: {
    port: 5173,
    // In development the browser talks only to Vite; `/api` is forwarded to the
    // API so no CORS configuration is needed (see docs/DECISIONS.md, ADR-006).
    proxy: {
      '/api': {
        target: process.env.VITE_API_PROXY_TARGET ?? 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
    },
  },
});
