import { execFileSync } from 'node:child_process';
import { WEB_ENV } from './env.js';

/**
 * Builds the web app with accounts on (emulator) into its own directory, so
 * the main end-to-end suite keeps its local-mode build in apps/web/dist.
 */
execFileSync(
  'apps/web/node_modules/.bin/vite',
  ['build', 'apps/web', '--outDir', '../../e2e/.auth-web', '--emptyOutDir', '--logLevel', 'warn'],
  { stdio: 'inherit', env: { ...process.env, ...WEB_ENV } },
);
