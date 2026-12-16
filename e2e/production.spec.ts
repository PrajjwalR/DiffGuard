import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { E2E_USER_KEY } from './fake-provider.js';
import { CART_A, CART_B, createGitRepo, createShopFolder } from './fixtures.js';

/**
 * The production setup in every engine (ADR-057, ADR-058): the API serves the
 * web build with its Content Security Policy, and users bring their own key.
 * AI calls go to a local fake provider; nothing here uses a real key or a
 * real AI service.
 */
const ORIGIN = 'http://127.0.0.1:3192';
const FAKE = 'http://127.0.0.1:3193';
test.use({ baseURL: ORIGIN });

/** Collects Content Security Policy violations reported by the page. */
async function watchCsp(page: Page) {
  const violations: string[] = [];
  await page.exposeFunction('reportCspViolation', (text: string) => {
    violations.push(text);
  });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      (window as unknown as { reportCspViolation: (text: string) => void }).reportCspViolation(
        `${event.violatedDirective} ${event.blockedURI}`,
      );
    });
  });
  return violations;
}

async function addKey(page: Page, key = E2E_USER_KEY) {
  await page.getByRole('button', { name: /Add your API key$/ }).click();
  const dialog = page.getByRole('dialog', { name: 'AI provider' });
  await dialog.getByLabel('Google Gemini API key').fill(key);
  await dialog.getByRole('button', { name: 'Check key' }).click();
  return dialog;
}

/** Chooses a provider by clicking its card, as a person would (the radio itself is visually hidden). */
async function pickProvider(dialog: Locator, name: string) {
  await dialog.locator('label', { hasText: name }).click();
  await expect(dialog.getByRole('radio', { name: new RegExp(name) })).toBeChecked();
}

async function compare(page: Page) {
  await page.getByLabel('Original (version A)').fill(CART_A);
  await page.getByLabel('Modified (version B)').fill(CART_B);
  await page.getByLabel(/File name/).fill('src/cart.ts');
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Comparison result' })).toBeVisible();
}

test('serves the app with a strict CSP and security headers, and nothing violates it', async ({
  page,
}) => {
  const violations = await watchCsp(page);
  const response = await page.goto('/app');
  const headers = response?.headers() ?? {};
  expect(headers['content-security-policy']).toContain("default-src 'self'");
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['x-frame-options']).toBe('DENY');
  // The theme script (inline, allowed by hash) ran: the page has a theme.
  await expect(page.locator('html')).toHaveAttribute('data-theme', /dark|light/);
  await compare(page);
  // Syntax highlighting (lazy chunks) works under the policy.
  await expect(page.locator('.tk').first()).toBeVisible();
  expect(violations).toEqual([]);
});

test('the landing page leads to the reviewer (no accounts here) under the same CSP', async ({
  page,
}) => {
  const violations = await watchCsp(page);
  const response = await page.goto('/');
  expect(response?.headers()['content-security-policy']).toContain("default-src 'self'");
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Review code changes');
  await page.getByRole('banner').getByRole('link', { name: 'Open app' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByRole('button', { name: 'Compare', exact: true })).toBeVisible();
  // A reload of a client-side page gets the app from the server.
  const reload = await page.reload();
  expect(reload?.status()).toBe(200);
  await expect(page.getByRole('button', { name: 'Compare', exact: true })).toBeVisible();
  expect(violations).toEqual([]);
});

test('Bring Your Own Key: check, choose a model, review, and the key reaches only the provider', async ({
  page,
  request,
}) => {
  const violations = await watchCsp(page);
  await page.goto('/app');
  await compare(page);
  const review = page.getByRole('region', { name: 'AI review' });
  await expect(review.getByRole('button', { name: 'Review with AI' })).toBeDisabled();

  const dialog = await addKey(page);
  await expect(dialog.getByText('The key works: 1 model available.')).toBeVisible();
  await expect(dialog.getByLabel('Model', { exact: true })).toHaveValue('gemini-3.5-flash-lite');
  await dialog.getByRole('button', { name: 'Use this key' }).click();
  await expect(page.getByRole('button', { name: /Using your key/ })).toContainText(
    'gemini-3.5-flash-lite',
  );

  const sentHeaders: string[] = [];
  page.on('request', (outgoing) => {
    if (outgoing.url().includes('/api/review')) {
      sentHeaders.push(outgoing.headers()['x-ai-api-key'] ?? '');
      expect(outgoing.url()).not.toContain(E2E_USER_KEY);
      expect(outgoing.postData() ?? '').not.toContain(E2E_USER_KEY);
    }
  });
  await review.getByRole('button', { name: 'Review with AI' }).click();
  await expect(review.getByText('No issues found in the reviewed change')).toBeVisible();
  expect(sentHeaders).toEqual([E2E_USER_KEY]);
  await expect(page.locator('body')).not.toContainText(E2E_USER_KEY);

  // The provider saw the key in its own header only, never in a URL.
  const seen = (await (await request.get(`${FAKE}/__requests`)).json()) as {
    url: string;
    headers: Record<string, string>;
  }[];
  const calls = seen.filter((call) => call.headers['x-goog-api-key'] === E2E_USER_KEY);
  expect(calls.some((call) => call.url.endsWith(':generateContent'))).toBe(true);
  for (const call of seen) expect(call.url).not.toContain(E2E_USER_KEY);
  expect(violations).toEqual([]);
});

test('several providers (ADR-063): an OpenAI key and a Groq key, switching between them', async ({
  page,
  request,
}) => {
  const violations = await watchCsp(page);
  await page.goto('/app');
  await compare(page);
  const review = page.getByRole('region', { name: 'AI review' });

  await page.getByRole('button', { name: /Add your API key$/ }).click();
  const dialog = page.getByRole('dialog', { name: 'AI provider' });
  await pickProvider(dialog, 'OpenAI');
  await dialog.getByLabel('OpenAI API key').fill(E2E_USER_KEY);
  await dialog.getByRole('button', { name: 'Check key' }).click();
  await expect(dialog.getByLabel('Model', { exact: true })).toHaveValue('gpt-5-mini');
  await dialog.getByRole('button', { name: 'Use this key' }).click();
  await expect(page.getByRole('button', { name: /Using your key/ })).toContainText('OpenAI');

  await page.getByRole('button', { name: /AI provider settings/ }).click();
  await pickProvider(dialog, 'Groq');
  await dialog.getByLabel('Groq API key').fill(E2E_USER_KEY);
  await dialog.getByRole('button', { name: 'Check key' }).click();
  await expect(dialog.getByLabel('Model', { exact: true })).toHaveValue('groq-chat-1');
  await dialog.getByRole('button', { name: 'Use this key' }).click();

  const sent: Record<string, string>[] = [];
  page.on('request', (outgoing) => {
    if (outgoing.url().includes('/api/review')) sent.push(outgoing.headers());
  });
  await review.getByRole('button', { name: 'Review with AI' }).click();
  await expect(review.getByText('No issues found in the reviewed change')).toBeVisible();

  // Back to OpenAI without re-entering its key.
  await page.getByRole('button', { name: /AI provider settings/ }).click();
  await pickProvider(dialog, 'OpenAI');
  await dialog.getByRole('button', { name: 'Use OpenAI for reviews' }).click();
  await page.keyboard.press('Escape');
  await review.getByRole('button', { name: 'Review again' }).click();
  await expect(review.getByText('No issues found in the reviewed change')).toBeVisible();

  expect(sent.map((headers) => [headers['x-ai-provider'], headers['x-ai-model']])).toEqual([
    ['groq', 'groq-chat-1'],
    ['openai', 'gpt-5-mini'],
  ]);
  const seen = (await (await request.get(`${FAKE}/__requests`)).json()) as {
    url: string;
    headers: Record<string, string>;
  }[];
  for (const path of ['/groq/chat/completions', '/openai/chat/completions']) {
    const call = seen.find((entry) => entry.url === path);
    expect(call?.headers.authorization).toBe(`Bearer ${E2E_USER_KEY}`);
  }
  for (const call of seen) expect(call.url).not.toContain(E2E_USER_KEY);
  await expect(page.locator('body')).not.toContainText(E2E_USER_KEY);
  expect(violations).toEqual([]);
});

test('a rejected key is explained and never kept', async ({ page }) => {
  await page.goto('/app');
  const dialog = await addKey(page, 'test-key-wrong-not-real-9999');
  await expect(dialog.getByText(/The provider rejected this API key/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Use this key' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /Add your API key$/ })).toBeVisible();
});

test('the key settings dialog meets WCAG 2.1 AA in both themes', async ({ page, browserName }) => {
  await page.goto('/app');
  const dialog = await addKey(page);
  await expect(dialog.getByText(/The key works/)).toBeVisible();
  for (const theme of ['dark', 'light']) {
    if (theme === 'light') {
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: /theme/i }).click();
      await page.waitForTimeout(600);
      await addKey(page);
      await expect(dialog.getByText(/The key works/)).toBeVisible();
    }
    const results = await new AxeBuilder({ page })
      .include('[role="dialog"]')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      // Five rules crash Playwright's Firefox (ADR-053); they run in Chromium and WebKit.
      .disableRules(
        browserName === 'firefox'
          ? [
              'aria-allowed-attr',
              'aria-conditional-attr',
              'aria-prohibited-attr',
              'nested-interactive',
              'label-content-name-mismatch',
            ]
          : [],
      )
      .analyze();
    expect(
      results.violations.map((v) => `${theme}: ${v.id} ${v.nodes[0]?.target.join(' ')}`),
    ).toEqual([]);
  }
});

test('project folder scanning (web worker) works under the CSP', async ({ page }) => {
  const shop = createShopFolder();
  try {
    const violations = await watchCsp(page);
    await page.goto('/app');
    await page.getByLabel('Original (version A)').fill(CART_A);
    await page.getByLabel('Modified (version B)').fill(CART_B);
    await page.getByLabel(/File name/).fill('src/cart.ts');
    await page.getByRole('button', { name: 'Project folder (preview)' }).click();
    await page.getByLabel('Choose a project folder').setInputFiles(shop.dir);
    await expect(page.getByLabel('Folder scan result')).toBeVisible();
    expect(violations).toEqual([]);
  } finally {
    shop.remove();
  }
});

test('Git history (its worker and libraries) works under the CSP', async ({
  page,
  browserName,
}) => {
  // Playwright's WebKit does not deliver hidden folders (.git) to a folder input (git.spec.ts).
  test.skip(browserName === 'webkit', 'No .git in Playwright WebKit folder input');
  const repo = createGitRepo();
  try {
    const violations = await watchCsp(page);
    await page.goto('/app');
    await page.getByRole('button', { name: 'Project folder (preview)' }).click();
    await page.getByLabel('Choose a project folder').setInputFiles(repo.dir);
    const panel = page.getByRole('region', { name: 'Git history' });
    await panel.getByRole('button', { name: 'Read Git history' }).click();
    await expect(panel).toContainText('On main');
    await panel.getByLabel('From').selectOption('main');
    await panel.getByLabel('To').selectOption('feature');
    await panel.getByRole('button', { name: 'Show changed files' }).click();
    await panel.getByRole('button', { name: 'Load src/price.ts into Step 1' }).click();
    await expect(page.getByLabel('Modified (version B)')).toHaveValue(
      'export const price = (n: number) => n * 3;\n',
    );
    expect(violations).toEqual([]);
  } finally {
    repo.remove();
  }
});

test('the privacy page is linked, readable, and within the CSP', async ({ page }) => {
  const violations = await watchCsp(page);
  await page.goto('/app');
  await page.getByRole('button', { name: /Add your API key$/ }).click();
  await expect(
    page.getByRole('dialog').getByRole('link', { name: 'How your code and key are handled' }),
  ).toHaveAttribute('href', '/privacy.html');
  await page.keyboard.press('Escape');
  await compare(page);
  await expect(page.getByRole('link', { name: 'What is sent, and where' })).toHaveAttribute(
    'href',
    '/privacy.html',
  );
  await page.goto('/privacy.html');
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy and security' })).toBeVisible();
  await expect(page.getByText(/stores no user data/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(results.violations.map((v) => v.id)).toEqual([]);
  expect(violations).toEqual([]);
});

test('the API refuses requests for other host names (DNS rebinding)', async ({ request }) => {
  const response = await request.post(`${ORIGIN}/api/compare`, {
    headers: { host: 'evil.example:3192' },
    data: { original: 'a\n', modified: 'b\n' },
  });
  expect(response.status()).toBe(403);
  // Platform health checks address the container directly; health answers for any host.
  const health = await request.get(`${ORIGIN}/api/health`, { headers: { host: '10.0.0.5:8080' } });
  expect(health.status()).toBe(200);
});
