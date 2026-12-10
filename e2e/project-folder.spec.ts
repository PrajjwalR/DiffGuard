import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  CART_A,
  CART_B,
  NEVER_SENT,
  createShopFolder,
  interceptApi,
  reviewResult,
} from './fixtures.js';

let shop: ReturnType<typeof createShopFolder>;

test.beforeAll(() => {
  shop = createShopFolder();
});

test.afterAll(() => {
  shop.remove();
});

/** Fails the test on any uncaught page error or console error. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

async function enterChange(page: Page) {
  await page.getByLabel('Original (version A)').fill(CART_A);
  await page.getByLabel('Modified (version B)').fill(CART_B);
  await page.getByLabel(/File name/).fill('src/cart.ts');
}

/**
 * Opens project folder mode and gives the folder to the folder input: the
 * path Firefox and Safari always use (Chromium's picker dialog cannot be
 * automated, so it gets the same input).
 */
async function selectFolder(page: Page) {
  await page.getByRole('button', { name: 'Project folder (preview)' }).click();
  await page.getByLabel('Choose a project folder').setInputFiles(shop.dir);
  await expect(page.getByLabel('Folder scan result')).toBeVisible();
}

const suggestionList = (page: Page) => page.getByRole('list', { name: 'Suggested related files' });
const reviewRegion = (page: Page) => page.getByRole('region', { name: 'AI review' });

test('scans a folder in the browser, suggests related files, and sends nothing', async ({
  page,
  browserName,
}) => {
  const errors = watchErrors(page);
  const api = await interceptApi(page, [reviewResult()]);
  await page.goto('/app');
  await enterChange(page);
  await selectFolder(page);

  const summary = page.getByLabel('Folder scan result');
  await expect(summary).toContainText(
    'Installed dependencies (node_modules, vendor, virtualenvs) 1',
  );
  if (browserName === 'webkit') {
    // Playwright's WebKit does not put hidden files (.gitignore, .env) into a folder
    // input, so neither reaches the page. Real Safari is checked by hand
    // (docs/BROWSER_TESTING.md).
    test.info().annotations.push({
      type: 'limitation',
      description: 'Hidden files are not delivered to the folder input in Playwright WebKit',
    });
    await expect(summary).toContainText('10 files can be analyzed');
  } else {
    await expect(summary).toContainText('9 files can be analyzed');
    await expect(summary).toContainText('1 .gitignore file applied');
    await expect(summary).toContainText('Possibly sensitive (.env, keys, credentials) 1');
    await expect(summary).toContainText('Ignored by .gitignore 1');
  }
  await expect(summary).toContainText('1 file blocked: credentials found');
  await expect(summary).toContainText('src/deploy.ts');

  const suggested = suggestionList(page).getByRole('checkbox');
  await expect(suggested).toHaveCount(7);
  await expect(page.getByRole('checkbox', { name: 'src/tax.ts' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'src/deploy.ts' })).toBeDisabled();
  await expect(page.getByRole('checkbox', { name: 'src/session.ts' })).not.toBeChecked();

  const map = page.getByRole('region', { name: 'Repository map' });
  await expect(map).toContainText('Lists 7 related files by path');
  await map.getByText('Show exactly what is sent').click();
  await expect(map.getByLabel('Repository map text')).toContainText(
    'src/round.ts (source): imported by src/price.ts',
  );

  // Scanning and suggesting send nothing.
  expect(api.apiPaths()).toEqual(['/api/health']);
  expect(errors).toEqual([]);
});

test('reviews with the repository map, then adds a requested file and reviews again', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const api = await interceptApi(page, [
    reviewResult([
      { path: 'src/checkout.ts', reason: 'Whether checkout expects the total without tax.' },
    ]),
    reviewResult(),
  ]);
  await page.goto('/app');
  await enterChange(page);
  await selectFolder(page);

  // Add only price.ts, so checkout.ts stays in the map as "not supplied".
  await page.getByRole('button', { name: 'Clear selection' }).click();
  await page.getByRole('checkbox', { name: 'src/price.ts' }).check();
  await page.getByRole('button', { name: 'Add 1 file to the review' }).click();
  await expect(page.getByText('Added 1 file to the review.')).toBeVisible();

  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Comparison result' })).toBeVisible();

  // The real API validates the request with the map (free, no AI).
  await page.getByRole('button', { name: 'Check context' }).click();
  await expect(page.getByText(/^1 of 1 files? would be sent/)).toBeVisible();

  await reviewRegion(page).getByRole('button', { name: 'Review with AI' }).click();
  await expect(reviewRegion(page).getByText('Files the AI asked to see')).toBeVisible();
  const [first] = api.reviews;
  expect(first?.mode).toBe('repository');
  expect(first?.context?.map((file) => file.path)).toEqual(['src/price.ts']);
  expect(first?.repository?.entries.map((entry) => entry.path)).toContain('src/checkout.ts');

  await reviewRegion(page).getByRole('button', { name: 'Add this file and review again' }).click();
  await expect.poll(() => api.reviews.length).toBe(2);
  await expect(reviewRegion(page).getByText('Files the AI asked to see')).toHaveCount(0);
  const second = api.reviews[1];
  expect(second?.context?.map((file) => file.path)).toEqual(['src/price.ts', 'src/checkout.ts']);
  expect(second?.context?.[1]?.content).toContain("import { total } from './cart';");

  // Excluded, ignored, and unselected contents never left the browser.
  const sent = api.sentText();
  for (const text of NEVER_SENT) expect(sent).not.toContain(text);
  expect(sent).not.toContain('node_modules');
  expect(api.apiPaths().filter((path) => path === '/api/review')).toHaveLength(2);
  expect(errors).toEqual([]);
});

test('the file tree works with the keyboard', async ({ page }) => {
  await interceptApi(page, [reviewResult()]);
  await page.goto('/app');
  await enterChange(page);
  await selectFolder(page);
  await page.getByRole('button', { name: 'Clear selection' }).click();

  const tree = page.getByRole('tree');
  const src = tree.getByRole('treeitem', { name: /^src/ });
  await src.focus();
  await page.keyboard.press('ArrowRight');
  await expect(src).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('ArrowDown');
  const firstFile = tree.locator('[role="treeitem"]:focus');
  await expect(firstFile).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Space');
  await expect(firstFile).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('group', { name: 'Selected files' })).toContainText(
    '1 file selected',
  );
});

test.describe('on a phone-sized screen', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('explains that project folders need a desktop browser, without overflow', async ({
    page,
  }) => {
    await interceptApi(page, [reviewResult()]);
    await page.goto('/app');
    await page.getByRole('button', { name: 'Project folder (preview)' }).click();
    await expect(page.getByText('Project folders need a desktop browser')).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow).toBe(false);
  });
});
