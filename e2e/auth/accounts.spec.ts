import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { EMULATOR_HOST, PROJECT_ID } from './env.js';

const EMULATOR = `http://${EMULATOR_HOST}`;
const PASSWORD = 'correct horse battery staple';

/** The links the emulator would have emailed (it sends no email). */
async function oobLink(request: APIRequestContext, email: string, type: string): Promise<string> {
  const response = await request.get(`${EMULATOR}/emulator/v1/projects/${PROJECT_ID}/oobCodes`);
  const { oobCodes } = (await response.json()) as {
    oobCodes: { email: string; requestType: string; oobLink: string }[];
  };
  const code = oobCodes.filter((item) => item.email === email && item.requestType === type).at(-1);
  if (!code) throw new Error(`No ${type} link for ${email}`);
  return code.oobLink;
}

/** Collects Content Security Policy violations reported by the page. */
function watchCsp(page: Page): string[] {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) violations.push(message.text());
  });
  return violations;
}

test.beforeEach(async ({ request }) => {
  await request.delete(`${EMULATOR}/emulator/v1/projects/${PROJECT_ID}/accounts`);
});

test('sign up, verify the email, use the app, log out, log in, delete the account', async ({
  page,
  request,
}) => {
  const violations = watchCsp(page);
  const email = `ada.${Date.now()}@example.com`;

  // Landing page → sign up.
  await page.goto('/');
  await page.getByRole('banner').getByRole('link', { name: 'Sign up' }).click();
  await expect(page).toHaveURL(/\/signup$/);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();

  // The app stays closed until the email is verified.
  await expect(page).toHaveURL(/\/verify-email$/);
  await expect(page.getByText(email)).toBeVisible();
  await page.goto('/app');
  await expect(page).toHaveURL(/\/verify-email$/);

  // Open the emailed link, then continue.
  await request.get(await oobLink(request, email, 'VERIFY_EMAIL'));
  await page.getByRole('button', { name: 'I have verified my email' }).click();
  await expect(page).toHaveURL(/\/app$/);

  // The reviewer works: the compare call carries a token the API verifies.
  await page
    .getByRole('region', { name: 'Getting started' })
    .getByRole('button', { name: 'Try an example' })
    .click();
  const compareCall = page.waitForRequest('**/api/compare');
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Comparison result' })).toBeVisible();
  expect((await compareCall).headers()['authorization']).toMatch(/^Bearer [\w-]+\.[\w-]+\./);

  // The session survives a reload.
  await page.reload();
  await expect(page.getByRole('button', { name: `Account: ${email}` })).toBeVisible();

  // Log out → home page; the app now needs a log-in.
  await page.getByRole('button', { name: `Account: ${email}` }).click();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/app');
  await expect(page).toHaveURL(/\/login\?next=%2Fapp$/);

  // A wrong password is explained; the right one opens the app.
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('not the password');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert')).toContainText('not correct');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/app$/);

  // Delete the account (re-entering the password).
  await page.getByRole('button', { name: `Account: ${email}` }).click();
  await page.getByRole('button', { name: 'Delete account…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete your account' });
  await dialog.getByLabel('Confirm with your password').fill(PASSWORD);
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Delete account' }).click();
  await expect(page).toHaveURL(/\/\?account=deleted$/);
  await expect(page.getByText('Your account was deleted.')).toBeVisible();

  // The account is gone.
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert')).toContainText('not correct');

  expect(violations).toEqual([]);
});

test('password reset sends a link without revealing whether the account exists', async ({
  page,
  request,
}) => {
  const email = `grace.${Date.now()}@example.com`;
  await request.post(
    `${EMULATOR}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key`,
    { data: { email, password: PASSWORD, returnSecureToken: true } },
  );

  await page.goto('/login');
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('status')).toContainText(`If an account exists for ${email}`);
  expect(await oobLink(request, email, 'PASSWORD_RESET')).toContain('oobCode=');

  // An unknown address gets the same answer.
  await page.goto('/reset-password');
  await page.getByLabel('Email').fill('nobody@example.com');
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('status')).toContainText('If an account exists');
});

test('the API checks emulator tokens: missing, forged, unverified', async ({ request }) => {
  expect((await request.get('/api/health')).status()).toBe(200);
  const body = { original: 'a', modified: 'b', fileName: 'a.ts' };
  const signUp = await request.post(
    `${EMULATOR}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key`,
    {
      data: { email: `api.${Date.now()}@example.com`, password: PASSWORD, returnSecureToken: true },
    },
  );
  const { idToken } = (await signUp.json()) as { idToken: string };
  const unverified = await request.post('/api/compare', {
    data: body,
    headers: { authorization: `Bearer ${idToken}` },
  });
  expect(unverified.status()).toBe(403);
  expect(await unverified.json()).toMatchObject({ error: { code: 'EMAIL_NOT_VERIFIED' } });

  const missing = await request.post('/api/compare', {
    data: { original: 'a', modified: 'b', fileName: 'a.ts' },
  });
  expect(missing.status()).toBe(401);
  const forged = await request.post('/api/compare', {
    data: { original: 'a', modified: 'b', fileName: 'a.ts' },
    headers: { authorization: 'Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.' },
  });
  expect(forged.status()).toBe(401);
});
