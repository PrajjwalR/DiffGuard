import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Resolve workspace packages to their TypeScript source (see docs/DECISIONS.md, ADR-005).
  resolve: { conditions: ['source'] },
  ssr: { resolve: { conditions: ['source'] } },
});
