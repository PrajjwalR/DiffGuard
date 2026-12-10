import { expect, test } from '@playwright/test';
import type { Request } from '@playwright/test';

/**
 * Phase 7 in real browsers: a pull request is read from api.github.com
 * (answered here by the test, never the real GitHub), cross-origin, without
 * cookies, and the token never reaches our own API.
 */
const SHA_BASE = 'a'.repeat(40);
const SHA_HEAD = 'b'.repeat(40);
const TOKEN = 'github_pat_E2E_never_leaves_github';

const PR = {
  number: 7,
  title: 'Price triples',
  state: 'open',
  html_url: 'https://github.com/shop/app/pull/7',
  changed_files: 2,
  user: { login: 'dev' },
  base: { ref: 'main', sha: SHA_BASE, repo: { full_name: 'shop/app' } },
  head: { ref: 'feature', sha: SHA_HEAD, repo: { full_name: 'shop/app' } },
};
const FILES = [
  { filename: 'src/price.ts', status: 'modified', additions: 1, deletions: 1 },
  { filename: 'src/cart.ts', status: 'added', additions: 2, deletions: 0 },
];
const CONTENT: Record<string, string> = {
  [`${SHA_BASE}:src/price.ts`]: 'export const price = (n: number) => n * 2;\n',
  [`${SHA_HEAD}:src/price.ts`]: 'export const price = (n: number) => n * 3;\n',
  [`${SHA_HEAD}:src/cart.ts`]:
    "import { price } from './price';\nexport const total = () => price(1);\n",
};
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, accept, x-github-api-version',
  'access-control-expose-headers': 'x-ratelimit-remaining, x-ratelimit-reset',
  'x-ratelimit-remaining': '4998',
};

test('loads a pull request from GitHub in the browser; the token stays with GitHub', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const requests: Request[] = [];
  page.on('request', (request) => requests.push(request));
  await page.route('https://api.github.com/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS });
      return;
    }
    const url = new URL(request.url());
    if (url.pathname === '/repos/shop/app/pulls/7') {
      await route.fulfill({ json: PR, headers: CORS });
      return;
    }
    if (url.pathname === '/repos/shop/app/pulls/7/files') {
      await route.fulfill({ json: FILES, headers: CORS });
      return;
    }
    const content = /^\/repos\/shop\/app\/contents\/(.+)$/.exec(url.pathname);
    const text = content ? CONTENT[`${url.searchParams.get('ref')}:${content[1]}`] : undefined;
    await route.fulfill(
      text === undefined
        ? { status: 404, json: {}, headers: CORS }
        : { status: 200, body: text, headers: CORS },
    );
  });

  await page.goto('/app');
  await page.getByRole('button', { name: 'GitHub PR' }).click();
  const panel = page.getByRole('region', { name: 'GitHub pull request' });
  await panel.getByText('Private repository? Add a read-only token').click();
  await panel.getByLabel('Fine-grained personal access token').fill(TOKEN);
  await panel.getByLabel('Pull request URL').fill('https://github.com/shop/app/pull/7');
  await panel.getByRole('button', { name: 'Load pull request' }).click();
  await panel.getByRole('button', { name: 'Load src/price.ts into Step 1' }).click();
  await expect(page.getByLabel('Modified (version B)')).toHaveValue(
    'export const price = (n: number) => n * 3;\n',
  );
  await panel.getByRole('button', { name: 'Add the other changed files as related files' }).click();
  await expect(panel.getByText(/Added 1 of 1 file to Related files/)).toBeVisible();

  // Compare uses our API with the loaded code; the token never goes there.
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Comparison result' })).toBeVisible();
  for (const request of requests) {
    const url = new URL(request.url());
    const headers = await request.allHeaders();
    if (url.host === 'api.github.com') {
      if (request.method() !== 'OPTIONS') expect(headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(headers.cookie).toBeUndefined();
    } else {
      expect(JSON.stringify(headers)).not.toContain(TOKEN);
      expect(request.postData() ?? '').not.toContain(TOKEN);
    }
  }
  expect(errors).toEqual([]);
});

test('reviews several pull request files together (Stage 8.3)', async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://api.github.com/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS });
      return;
    }
    const url = new URL(request.url());
    if (url.pathname === '/repos/shop/app/pulls/7') {
      await route.fulfill({ json: PR, headers: CORS });
      return;
    }
    if (url.pathname === '/repos/shop/app/pulls/7/files') {
      await route.fulfill({ json: FILES, headers: CORS });
      return;
    }
    const content = /^\/repos\/shop\/app\/contents\/(.+)$/.exec(url.pathname);
    const text = content ? CONTENT[`${url.searchParams.get('ref')}:${content[1]}`] : undefined;
    await route.fulfill(
      text === undefined
        ? { status: 404, json: {}, headers: CORS }
        : { status: 200, body: text, headers: CORS },
    );
  });
  const reviews: { additionalChanges?: { fileName: string }[] }[] = [];
  await page.route('**/api/review', async (route) => {
    reviews.push(route.request().postDataJSON() as { additionalChanges?: { fileName: string }[] });
    await route.fulfill({
      json: {
        status: 'completed',
        summary: {
          overallAssessment: 'Answered by the test; no AI call.',
          majorRisk: null,
          totalFindings: 0,
          bySeverity: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
          missingContext: [],
          requestedFiles: [],
        },
        findings: [],
        metadata: {
          fileName: 'src/price.ts',
          language: 'typescript',
          scope: 'with_context',
          context: null,
          repository: null,
          changes: [],
          analysisComplete: true,
          discardedFindings: 0,
          limitations: ['Answered by the end-to-end test.'],
          provider: 'e2e',
          model: 'e2e-stub',
          promptVersion: 'review-multi-v1',
          durationMs: 1,
        },
      },
    });
  });

  await page.goto('/app');
  await page.getByRole('button', { name: 'GitHub PR' }).click();
  const panel = page.getByRole('region', { name: 'GitHub pull request' });
  await panel.getByLabel('Pull request URL').fill('https://github.com/shop/app/pull/7');
  await panel.getByRole('button', { name: 'Load pull request' }).click();
  await panel.getByRole('checkbox', { name: 'Review src/price.ts together' }).check();
  await panel.getByRole('checkbox', { name: 'Review src/cart.ts together' }).check();
  await panel.getByRole('button', { name: 'Review 2 files together' }).click();
  await expect(page.getByRole('region', { name: 'Changed files reviewed together' })).toContainText(
    'src/cart.ts',
  );

  // The real API compares both files (free, no AI).
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  const tabs = page.getByRole('tablist', { name: 'Changed files' });
  await expect(tabs.getByRole('tab')).toHaveCount(2);
  await tabs.getByRole('tab', { name: /src\/cart\.ts/ }).click();
  await expect(page.getByRole('region', { name: 'Comparison result' })).toContainText('price(1)');
  await page.screenshot({ path: testInfo.outputPath('multi-file.png') });

  await page
    .getByRole('region', { name: 'AI review' })
    .getByRole('button', { name: 'Review with AI' })
    .click();
  await expect.poll(() => reviews.length).toBe(1);
  expect(reviews[0]?.additionalChanges?.map((change) => change.fileName)).toEqual(['src/cart.ts']);
  // The real API accepts exactly what the page sent (the free context endpoint; no AI).
  const prepared = await page.request.post('/api/context/prepare', { data: reviews[0] });
  expect(prepared.status()).toBe(200);
  expect(errors).toEqual([]);
});
