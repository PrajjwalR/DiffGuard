import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { CART_A, CART_B, interceptApi, reviewResult } from './fixtures.js';

/**
 * Stage 8.12: drag and drop (as far as a browser lets a test produce it) and
 * tablet layouts, in every engine. No AI call, no network beyond the local API.
 */

// Built at runtime so no credential-shaped literal lives in the repository.
const TOKEN = ['gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');

/** Dispatches a real drop event carrying these files on the target. */
async function dropFiles(page: Page, target: Locator, files: { name: string; text: string }[]) {
  const dataTransfer = await page.evaluateHandle((list) => {
    const transfer = new DataTransfer();
    for (const { name, text } of list) transfer.items.add(new File([text], name));
    return transfer;
  }, files);
  await target.dispatchEvent('dragover', { dataTransfer });
  await target.dispatchEvent('drop', { dataTransfer });
}

const noHorizontalScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('dropping files adds them as related files and still checks them for secrets', async ({
  page,
}) => {
  await interceptApi(page, [reviewResult()]);
  await page.goto('/app');
  await dropFiles(page, page.getByTestId('context-drop-zone'), [
    { name: 'price.ts', text: 'export const price = (n: number) => n * 2;\n' },
    { name: 'config.ts', text: `export const token = "${TOKEN}";\n` },
  ]);
  const list = page.getByRole('list', { name: 'Related files' });
  await expect(list.getByLabel('Path of related file 1')).toHaveValue('price.ts');
  await expect(list.getByLabel('Path of related file 2')).toHaveValue('config.ts');
  await expect(list).toContainText('Blocked: contains a GitHub token');
  await expect(list).not.toContainText(TOKEN);
});

test('dropping files instead of a folder explains what to drop', async ({ page }) => {
  await interceptApi(page, [reviewResult()]);
  await page.goto('/app');
  await page.getByRole('button', { name: 'Project folder (preview)' }).click();
  const zone = page.getByTestId('folder-drop-zone');
  await dropFiles(page, zone, [{ name: 'cart.ts', text: CART_B }]);
  await expect(
    page.getByText('That is a file, not a folder. Drop a project folder.'),
  ).toBeVisible();
  await dropFiles(page, zone, [
    { name: 'a.ts', text: 'a' },
    { name: 'b.ts', text: 'b' },
  ]);
  await expect(page.getByText('Drop a single folder.')).toBeVisible();
});

for (const [name, viewport] of [
  ['tablet portrait', { width: 768, height: 1024 }],
  ['tablet landscape', { width: 1024, height: 768 }],
] as const) {
  test.describe(name, () => {
    test.use({ viewport });

    test('compare and review without horizontal scrolling', async ({ page }) => {
      await interceptApi(page, [reviewResult()]);
      await page.goto('/app');
      expect(await noHorizontalScroll(page)).toBe(true);

      await page.getByLabel('Original (version A)').fill(CART_A);
      await page.getByLabel('Modified (version B)').fill(CART_B);
      await page.getByLabel(/File name/).fill('src/cart.ts');
      await page
        .getByRole('button', { name: 'Compare', exact: true })
        .locator('visible=true')
        .first()
        .click();
      const review = page.getByRole('region', { name: 'AI review' });
      await review.getByRole('button', { name: 'Review with AI' }).click();
      await expect(review.getByText('No issues found in the reviewed change')).toBeVisible();
      // Below 1,280 px the diff and the review share the space behind a switch.
      const views = page.getByRole('group', { name: 'Workspace view' });
      await views.getByRole('button', { name: /Diff/ }).click();
      await expect(page.getByRole('region', { name: 'Comparison result' })).toBeVisible();
      expect(await noHorizontalScroll(page)).toBe(true);
      await views.getByRole('button', { name: /AI review/ }).click();
      await expect(review).toBeVisible();
      expect(await noHorizontalScroll(page)).toBe(true);

      // Every visible button can be reached and is at least 24 px tall (WCAG 2.2 target size).
      const small = await page.evaluate(() => {
        const tooSmall: string[] = [];
        for (const button of document.querySelectorAll('button')) {
          if (button.offsetParent === null) continue;
          const box = button.getBoundingClientRect();
          if (box.height < 24 || box.width < 24) tooSmall.push(button.textContent.trim());
        }
        return tooSmall;
      });
      expect(small).toEqual([]);
    });
  });
}
