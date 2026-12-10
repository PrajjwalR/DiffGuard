// @ts-check
import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      'e2e/test-results/**',
      'playwright-report/**',
      '.vercel/**',
      'e2e/.auth-web/**',
    ],
  },

  js.configs.recommended,

  // Type-aware rules for all TypeScript code. These catch real bugs
  // (floating promises, unsafe `any` flows) rather than style issues.
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },

  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat['recommended-latest']],
    rules: {
      // Architecture boundary: the frontend renders results, it never computes them.
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@ai-code-reviewer/review-engine',
              message: 'Review/diff logic runs in the API. Call it through src/api/client.ts.',
            },
          ],
        },
      ],
    },
  },

  {
    files: ['**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
  },

  // Operator scripts run in Node (e.g. scripts/smoke-test.mjs).
  {
    files: ['scripts/**/*.mjs'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: {
      globals: { process: 'readonly', console: 'readonly', fetch: 'readonly' },
    },
  },
);
