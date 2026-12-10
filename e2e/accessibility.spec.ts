import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { CART_A, CART_B, createShopFolder, interceptApi, reviewResult } from './fixtures.js';

/**
 * Playwright's Firefox (1.65.2, axe-core 4.14.1) crashes its content process in
 * these five rules once the page has been interacted with (a focused field or an
 * expanded toggle); isolated rule by rule in Stage 8.12. Firefox runs every other
 * rule; these five run in Chromium and WebKit on the same pages (ADR-053).
 */
const FIREFOX_CRASHING_RULES = [
  'aria-allowed-attr',
  'aria-conditional-attr',
  'aria-prohibited-attr',
  'nested-interactive',
  'label-content-name-mismatch',
];

/**
 * Automated accessibility audit (Stage 8.7): axe-core with the WCAG 2.1 A/AA
 * rules on the main screens, in both themes, in every engine. Answers from
 * the AI and GitHub are given by the test (no AI call, no network).
 */
let shop: ReturnType<typeof createShopFolder>;
test.beforeAll(() => {
  shop = createShopFolder();
});
test.afterAll(() => {
  shop.remove();
});

const FINDING = {
  id: 'F1',
  title: 'Tax is added to the total without rounding',
  severity: 'medium',
  category: 'logic',
  summary: 'Totals can have fractional cents.',
  explanation: 'tax(1) returns 0.2.',
  whyIncorrect: 'Prices are in cents.',
  trigger: 'Any cart.',
  impact: 'Wrong totals.',
  fileName: 'src/cart.ts',
  location: { precision: 'exact', side: 'modified', startLine: 3, endLine: 3 },
  evidence: 'export const total = () => price(1) + tax(1);',
  evidenceVerified: true,
  remediation: 'Round the tax.',
  confidence: 'medium',
  origin: 'changed_file',
  related: [],
};

/** Every WCAG 2.1 A/AA violation on the page, with where and (for contrast) how much. */
async function violationsOf(page: Page, label: string): Promise<string[]> {
  // From the top: text scrolled under the translucent sticky header is not readable anyway.
  await page.evaluate(() => {
    window.scrollTo(0, 0);
  });

  const firefox = page.context().browser()?.browserType().name() === 'firefox';
  const results = await new AxeBuilder({ page })
    // Best-practice rules (headings, landmarks) too; in Firefox several of them hit the same crash.
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', ...(firefox ? [] : ['best-practice'])])
    .disableRules(firefox ? FIREFOX_CRASHING_RULES : [])
    .analyze();
  return results.violations.flatMap((violation) =>
    violation.nodes.map(
      (node) =>
        `${label}: ${violation.id} (${violation.impact ?? 'n/a'}) ${node.target.join(' ')}${
          node.any[0]?.message ? ` — ${node.any[0].message}` : ''
        }`,
    ),
  );
}

/** Audits the page in the dark and the light theme and reports everything found. */
async function bothThemes(page: Page, label: string) {
  const found = await violationsOf(page, `${label} (dark)`);
  await page.getByRole('button', { name: /theme/i }).click();
  // Measure settled colours, not the theme change while it animates (longer than --t-slow).
  await page.waitForTimeout(600);
  found.push(...(await violationsOf(page, `${label} (light)`)));
  await page.getByRole('button', { name: /theme/i }).click();
  // Back to dark, settled, so a following audit never measures a transition.
  await page.waitForTimeout(600);
  for (const line of found) console.log(`A11Y ${line}`);
  expect(found, found.join('\n')).toEqual([]);
}

test('landing page', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await bothThemes(page, 'landing');
});

test('start screen', async ({ page }) => {
  await interceptApi(page, [reviewResult()]);
  await page.goto('/app');
  // The reviewer is a lazy chunk: audit it, not the loading screen.
  await expect(page.getByRole('button', { name: 'Compare', exact: true })).toBeVisible();
  await bothThemes(page, 'start');
});

test('review with a finding and its investigation', async ({ page }) => {
  await interceptApi(page, [
    {
      ...reviewResult(),
      summary: {
        ...reviewResult().summary,
        totalFindings: 1,
        bySeverity: { critical: 0, high: 0, medium: 1, low: 0, info: 0 },
      },
      // Answered after an automatic retry, so the retry note is audited too.
      metadata: { ...reviewResult().metadata, providerCalls: 2 },
      findings: [FINDING],
    },
  ]);
  await page.route('**/api/investigate', (route) =>
    route.fulfill({
      json: {
        findingId: 'F1',
        verdict: 'inconclusive',
        summary: 'Depends on how prices are stored.',
        evidence: [
          {
            fileName: 'src/cart.ts',
            location: { precision: 'exact', side: 'modified', startLine: 3, endLine: 3 },
            quote: 'export const total = () => price(1) + tax(1);',
            evidenceVerified: true,
            supports: 'finding',
            explanation: 'Adds the tax.',
          },
        ],
        reasoning: [
          { claim: 'total adds tax(1).', basis: 'shown', evidence: 0 },
          { claim: 'Prices are stored in cents.', basis: 'assumed', evidence: null },
        ],
        missingContext: ['How prices are stored.'],
        requestedFiles: [],
        metadata: {
          modelVerdict: 'confirmed',
          discardedEvidence: 0,
          limitations: ['Answered by the test.'],
          provider: 'e2e',
          model: 'e2e-stub',
          promptVersion: 'investigate-v2',
          durationMs: 1,
        },
      },
    }),
  );
  await page.goto('/app');
  await page.getByLabel('Original (version A)').fill(CART_A);
  await page.getByLabel('Modified (version B)').fill(CART_B);
  await page.getByLabel(/File name/).fill('src/cart.ts');
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  const review = page.getByRole('region', { name: 'AI review' });
  await review.getByRole('button', { name: 'Review with AI' }).click();
  await review.getByRole('button', { name: 'Investigate' }).click();
  await expect(review.getByText(/The AI leaned towards/)).toBeVisible();
  await expect(review.getByRole('note').first()).toContainText('second attempt');
  await bothThemes(page, 'review');
});

test('project folder mode with suggestions and the repository map', async ({ page }) => {
  await interceptApi(page, [reviewResult()]);
  await page.goto('/app');
  await page.getByLabel('Original (version A)').fill(CART_A);
  await page.getByLabel('Modified (version B)').fill(CART_B);
  await page.getByLabel(/File name/).fill('src/cart.ts');
  await page.getByRole('button', { name: 'Project folder (preview)' }).click();
  await page.getByLabel('Choose a project folder').setInputFiles(shop.dir);
  await expect(page.getByLabel('Folder scan result')).toBeVisible();
  await page
    .getByRole('region', { name: 'Repository map' })
    .getByText('Show exactly what is sent')
    .click();
  await bothThemes(page, 'folder');
});

test('GitHub pull request panel', async ({ page }) => {
  await interceptApi(page, [reviewResult()]);
  await page.goto('/app');
  await page.getByRole('button', { name: 'GitHub PR' }).click();
  const panel = page.getByRole('region', { name: 'GitHub pull request' });
  await panel.getByText('Private repository? Add a read-only token').click();
  await bothThemes(page, 'github');
});

/** Secret notice for the changed code (ADR-054), in all three states. */
const TOKEN = ['gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');
const POSSIBLE = 'const password = "s3cretValue99";\n';

async function compareCode(page: Page, modified: string) {
  await page.getByLabel('Original (version A)').fill('const password = readPassword();\n');
  await page.getByLabel('Modified (version B)').fill(modified);
  await page.getByLabel(/File name/).fill('src/auth.ts');
  // Phone width adds a sticky Compare button; use the one that is visible.
  await page
    .getByRole('button', { name: 'Compare', exact: true })
    .locator('visible=true')
    .first()
    .click();
  return page.getByRole('region', { name: 'AI review' });
}

test('secret notice: credential blocks the review', async ({ page }) => {
  await interceptApi(page, [reviewResult()]);
  await page.goto('/app');
  const review = await compareCode(page, `const token = "${TOKEN}";\n`);
  await expect(review.getByText('The changed code contains a credential')).toBeVisible();
  await expect(review).not.toContainText(TOKEN);
  await expect(review.getByRole('button', { name: 'Review with AI' })).toBeDisabled();
  await bothThemes(page, 'secret blocked');
});

test('secret notice: confirm with the keyboard, then review', async ({ page }) => {
  await interceptApi(page, [reviewResult()]);
  await page.goto('/app');
  const review = await compareCode(page, POSSIBLE);
  const confirm = review.getByRole('checkbox', { name: /they are not real secrets/ });
  const button = review.getByRole('button', { name: 'Review with AI' });
  await expect(button).toBeDisabled();
  await bothThemes(page, 'secret unconfirmed');

  await confirm.focus();
  await page.keyboard.press('Space');
  await expect(confirm).toBeChecked();
  await expect(button).toBeEnabled();
  await bothThemes(page, 'secret confirmed');

  await button.focus();
  await page.keyboard.press('Enter');
  await expect(review.getByText('No issues found in the reviewed change')).toBeVisible();
});

test.describe('phone width', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test('landing page fits the screen', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await bothThemes(page, 'phone landing');
  });

  test('start screen and folder notice', async ({ page }) => {
    await interceptApi(page, [reviewResult()]);
    await page.goto('/app');
    await page.getByRole('button', { name: 'Project folder (preview)' }).click();
    await expect(page.getByText('Project folders need a desktop browser')).toBeVisible();
    await bothThemes(page, 'phone');
  });

  test('secret notice fits the screen', async ({ page }) => {
    await interceptApi(page, [reviewResult()]);
    await page.goto('/app');
    const review = await compareCode(page, POSSIBLE);
    await expect(review.getByRole('checkbox', { name: /they are not real secrets/ })).toBeVisible();
    // No horizontal scrolling at phone width.
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await bothThemes(page, 'phone secret');
  });
});
