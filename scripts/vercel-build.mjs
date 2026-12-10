#!/usr/bin/env node
/**
 * Builds the Vercel deployment with the Build Output API (ADR-062): Vercel
 * runs `pnpm build && node scripts/vercel-build.mjs` (see vercel.json) and
 * deploys `.vercel/output` as is:
 *
 *   static/                 the built web app (apps/web/dist)
 *   functions/api.func/     the Fastify API bundled into one ES module
 *   config.json             routing, security headers (CSP), caching
 *
 * Everything is decided here, in the repository, and can be built and
 * checked locally (`node scripts/vercel-preview.mjs` serves the result).
 * Usage: node scripts/vercel-build.mjs [--allow-local-mode]
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { WEB_APP_PATHS } from '../packages/shared/dist/index.js';
import {
  contentSecurityPolicy,
  inlineScriptHashes,
  SECURITY_HEADERS,
} from '../apps/api/dist/hosting.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const webDist = join(root, 'apps/web/dist');
const output = join(root, '.vercel/output');
const functionDir = join(output, 'functions/api.func');
/** Vercel's Node.js runtime; Hobby allows up to 300 s with Fluid compute. */
const RUNTIME = 'nodejs24.x';
const MAX_DURATION_S = 300;

const fail = (message) => {
  console.error(`vercel-build: ${message}`);
  process.exit(1);
};

if (!existsSync(join(webDist, 'index.html')))
  fail('apps/web/dist is missing: run `pnpm build` first.');

// The web build and the function must agree on the Firebase project, or every call fails.
const authDomain = process.env.VITE_FIREBASE_AUTH_DOMAIN?.trim();
const webProject = process.env.VITE_FIREBASE_PROJECT_ID?.trim();
const apiProject = process.env.FIREBASE_PROJECT_ID?.trim() || webProject;
if (!authDomain || !webProject) {
  if (!process.argv.includes('--allow-local-mode')) {
    fail(
      'VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, and VITE_FIREBASE_APP_ID must be set (see docs/DEPLOYMENT.md).',
    );
  }
} else if (apiProject !== webProject) {
  fail(
    `FIREBASE_PROJECT_ID (${apiProject}) differs from VITE_FIREBASE_PROJECT_ID (${webProject}).`,
  );
}
const builtPage = readFileSync(join(webDist, 'index.html'), 'utf8');
const builtWithProject = (project) =>
  readdirSync(join(webDist, 'assets'))
    .filter((name) => name.endsWith('.js'))
    .some((name) => readFileSync(join(webDist, 'assets', name), 'utf8').includes(project));
if (webProject && !builtWithProject(webProject)) {
  fail('apps/web/dist was built without the Firebase variables: set them before `pnpm build`.');
}

rmSync(output, { recursive: true, force: true });
mkdirSync(functionDir, { recursive: true });

// 1. Static files.
cpSync(webDist, join(output, 'static'), { recursive: true });

// 2. The function: one ES module, workspace packages from TypeScript source (ADR-005).
await build({
  entryPoints: [join(root, 'apps/api/src/vercel.ts')],
  outfile: join(functionDir, 'index.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  conditions: ['source'],
  // CommonJS dependencies (the TypeScript compiler among them) expect `require`, `__filename`,
  // and `__dirname`, which ES modules do not define.
  banner: {
    js: [
      "import { createRequire as __createRequire } from 'node:module';",
      "import { fileURLToPath as __fileURLToPath } from 'node:url';",
      'const require = __createRequire(import.meta.url);',
      'const __filename = __fileURLToPath(import.meta.url);',
      "const __dirname = __fileURLToPath(new URL('.', import.meta.url));",
    ].join(' '),
  },
  minify: true,
  // Readable stack traces in the function logs.
  keepNames: true,
  legalComments: 'linked',
  logLevel: 'warning',
});
writeFileSync(
  join(functionDir, '.vc-config.json'),
  `${JSON.stringify(
    {
      runtime: RUNTIME,
      handler: 'index.mjs',
      launcherType: 'Nodejs',
      // Fastify reads the raw request body itself.
      shouldAddHelpers: false,
      maxDuration: MAX_DURATION_S,
    },
    null,
    2,
  )}\n`,
);

// 3. Routing and headers.
const csp = contentSecurityPolicy(inlineScriptHashes(builtPage), {
  firebaseAuthDomain: authDomain,
});
const pagePattern = WEB_APP_PATHS.map((path) => path.slice(1).replace(/[-/]/g, '\\$&')).join('|');
const config = {
  version: 3,
  routes: [
    {
      src: '^/(.*)$',
      headers: {
        ...SECURITY_HEADERS,
        'Content-Security-Policy': csp,
        'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      },
      continue: true,
    },
    {
      src: '^/assets/(.*)$',
      headers: { 'Cache-Control': 'public, max-age=31536000, immutable' },
      continue: true,
    },
    // The API, including unknown /api paths (the function answers them with JSON errors). The
    // original path travels in a query parameter, so the function sees it whatever URL Vercel
    // passes after the rewrite (restored in apps/api/src/vercel.ts).
    { src: '^/api(/.*)?$', dest: '/api?__route=$1' },
    { handle: 'filesystem' },
    // Client-side pages (ADR-059); anything else gets the app's "not found" page.
    {
      src: `^/(?:${pagePattern})/?$`,
      dest: '/index.html',
      headers: { 'Cache-Control': 'no-cache' },
    },
    { src: '^/.*$', dest: '/index.html', status: 404, headers: { 'Cache-Control': 'no-cache' } },
  ],
};
writeFileSync(join(output, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);

console.log(
  `vercel-build: .vercel/output ready (function ${RUNTIME}, maxDuration ${MAX_DURATION_S} s, accounts ${webProject ? `on, project ${webProject}` : 'OFF (local mode)'})`,
);
