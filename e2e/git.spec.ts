import { expect, test } from '@playwright/test';
import { createGitRepo, interceptApi, reviewResult } from './fixtures.js';

/**
 * Phase 6 in real browsers: Git history is read from the selected folder in
 * the scan worker (isomorphic-git), read-only, and nothing is sent.
 */
let repo: ReturnType<typeof createGitRepo>;

test.beforeAll(() => {
  repo = createGitRepo();
});

test.afterAll(() => {
  repo.remove();
});

test('reads Git history in the browser and loads a change into Step 1', async ({
  page,
  browserName,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const api = await interceptApi(page, [reviewResult()]);
  await page.goto('/app');
  await page.getByRole('button', { name: 'Project folder (preview)' }).click();
  await page.getByLabel('Choose a project folder').setInputFiles(repo.dir);
  await expect(page.getByLabel('Folder scan result')).toBeVisible();

  const panel = page.getByRole('region', { name: 'Git history' });
  if (browserName === 'webkit') {
    // Playwright's WebKit does not deliver hidden folders (.git) to a folder input.
    test.info().annotations.push({
      type: 'limitation',
      description: 'No .git in Playwright WebKit folder input; real Safari is checked by hand',
    });
    await expect(panel).toHaveCount(0);
    return;
  }

  await panel.getByRole('button', { name: 'Read Git history' }).click();
  await expect(panel).toContainText('On main');
  await panel.getByLabel('From').selectOption('main');
  await panel.getByLabel('To').selectOption('feature');
  await panel.getByRole('button', { name: 'Show changed files' }).click();
  await expect(panel.getByRole('status')).toContainText(
    '1 changed file between main and feature. 1 excluded file (for example secrets) changed too',
  );
  await panel.getByRole('button', { name: 'Load src/price.ts into Step 1' }).click();
  await expect(page.getByLabel('Original (version A)')).toHaveValue(
    'export const price = (n: number) => n * 2;\n',
  );
  await expect(page.getByLabel('Modified (version B)')).toHaveValue(
    'export const price = (n: number) => n * 3;\n',
  );
  await expect(page.getByLabel(/File name/)).toHaveValue('src/price.ts');

  // The loaded change works end to end: compare uses the real API.
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Comparison result' })).toBeVisible();
  expect(api.apiPaths()).toEqual(['/api/health', '/api/compare']);
  expect(api.sentText()).not.toContain('E2E_ENV_VALUE');
  expect(errors).toEqual([]);
});
