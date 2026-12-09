import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Page, Request } from '@playwright/test';

/** Version A / B of the changed file, `src/cart.ts`: Version B adds a tax import. */
export const CART_A = "import { price } from './price';\nexport const total = () => price(1);\n";
export const CART_B =
  "import { price } from './price';\nimport { tax } from './tax';\nexport const total = () => price(1) + tax(1);\n";

/** Text that must never leave the browser: it is only in excluded or unselected files. */
export const NEVER_SENT = ['E2E_ENV_VALUE_never_sent', 'E2E_IGNORED_never_sent', 'hunter2hunter2'];

const PRIVATE_KEY = ['-----BEGIN ', 'RSA PRIVATE', ' KEY-----\nabc'].join('');

const SHOP: Record<string, string> = {
  '.gitignore': 'generated/\n',
  '.env': 'API_TOKEN=E2E_ENV_VALUE_never_sent\n',
  'generated/schema.ts': 'export const schema = "E2E_IGNORED_never_sent";\n',
  'node_modules/left-pad/index.js': 'module.exports = () => "";\n',
  'src/cart.ts': CART_A,
  'src/price.ts':
    "import { round } from './round';\nexport const price = (n: number) => round(n);\n",
  'src/round.ts': 'export const round = (n: number) => Math.round(n);\n',
  'src/tax.ts': 'export const tax = (n: number) => n * 0.2;\n',
  'src/checkout.ts': "import { total } from './cart';\nexport const checkout = () => total();\n",
  'src/cart.test.ts': "import { total } from './cart';\ntest('total', () => total());\n",
  'src/session.ts': 'import { total } from \'./cart\';\nconst password = "hunter2hunter2";\n',
  'src/deploy.ts': `import { total } from './cart';\nexport const key = \`${PRIVATE_KEY}\`;\n`,
  'src/unrelated.ts': 'export const nothing = 0;\n',
};

/** Writes the test project to a new temporary folder; returns its path and a cleanup. */
export function createShopFolder(): { dir: string; remove: () => void } {
  const base = mkdtempSync(join(tmpdir(), 'acr-e2e-'));
  const dir = join(base, 'shop');
  for (const [path, text] of Object.entries(SHOP)) {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return {
    dir,
    remove: () => {
      rmSync(base, { recursive: true, force: true });
    },
  };
}

/** A complete, schema-valid repository-mode result; the test decides what the AI "asks for". */
export function reviewResult(requestedFiles: { path: string; reason: string }[] = []) {
  return {
    status: 'completed',
    summary: {
      overallAssessment: 'Adds tax to the total (answered by the test; no AI call).',
      majorRisk: null,
      totalFindings: 0,
      bySeverity: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      missingContext: requestedFiles.map((file) => file.reason),
      requestedFiles,
    },
    findings: [],
    metadata: {
      fileName: 'src/cart.ts',
      language: 'typescript',
      scope: 'repository',
      context: null,
      repository: {
        changedPath: 'src/cart.ts',
        entries: 7,
        shownEntries: 1,
        omittedEntries: 0,
        chars: 400,
      },
      analysisComplete: true,
      discardedFindings: 0,
      limitations: ['Answered by the end-to-end test.'],
      provider: 'e2e',
      model: 'e2e-stub',
      promptVersion: 'review-repo-v1',
      durationMs: 1,
    },
  };
}

export interface ReviewBody {
  mode?: string;
  repository?: { changedPath: string; entries: { path: string }[] };
  context?: { path: string; content: string }[];
}

/**
 * Answers `POST /api/review` inside the browser (never reaching the API), with
 * the given results in order, and records every request the page makes.
 */
export async function interceptApi(page: Page, results: unknown[]) {
  const reviews: ReviewBody[] = [];
  const requests: Request[] = [];
  page.on('request', (request) => requests.push(request));
  await page.route('**/api/review', async (route) => {
    reviews.push(route.request().postDataJSON() as ReviewBody);
    const result = results[Math.min(reviews.length - 1, results.length - 1)];
    await route.fulfill({ json: result });
  });
  return {
    reviews,
    /** Paths of every API request so far, in order. */
    apiPaths: () =>
      requests
        .map((request) => new URL(request.url()).pathname)
        .filter((path) => path.startsWith('/api/')),
    /** Every request body the page sent, as text. */
    sentText: () => requests.map((request) => request.postData() ?? '').join('\n'),
  };
}

/**
 * A real Git repository (main and feature branches; `.env` committed and
 * changed, so excluded files are exercised), packed with `git gc`.
 */
export function createGitRepo() {
  const base = mkdtempSync(join(tmpdir(), 'acr-e2e-git-'));
  const dir = join(base, 'shop');
  mkdirSync(dir);
  const run = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: dir,
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  run('init', '-q', '-b', 'main');
  run('config', 'user.name', 'E2E');
  run('config', 'user.email', 'e2e@example.com');
  run('config', 'commit.gpgsign', 'false');
  write('src/price.ts', 'export const price = (n: number) => n * 2;\n');
  write('.env', 'TOKEN=E2E_ENV_VALUE_never_sent\n');
  run('add', '-A', '-f');
  run('commit', '-q', '-m', 'Initial commit');
  run('checkout', '-q', '-b', 'feature');
  write('src/price.ts', 'export const price = (n: number) => n * 3;\n');
  write('.env', 'TOKEN=E2E_ENV_VALUE_changed_never_sent\n');
  run('commit', '-q', '-am', 'Price triples');
  run('gc', '-q');
  run('checkout', '-q', 'main');
  return {
    dir,
    remove: () => {
      rmSync(base, { recursive: true, force: true });
    },
  };
}
