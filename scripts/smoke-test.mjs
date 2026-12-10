#!/usr/bin/env node
/**
 * Production smoke test for a deployed DiffGuard (docs/DEPLOYMENT.md). Makes
 * no AI call, sends no key, and signs nobody in. Usage:
 *
 *   node scripts/smoke-test.mjs https://diffguard.vercel.app
 *   node scripts/smoke-test.mjs http://127.0.0.1:3297 --local   (local preview: no HTTPS checks)
 *
 * Exits with 1 if any check fails.
 */
const base = (process.argv[2] ?? '').replace(/\/$/, '');
const local = process.argv.includes('--local');
if (!/^https?:\/\//.test(base)) {
  console.error('Usage: node scripts/smoke-test.mjs <base URL, e.g. https://diffguard.vercel.app>');
  process.exit(2);
}
const https = base.startsWith('https://');
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail });

async function get(path, init) {
  const response = await fetch(`${base}${path}`, { redirect: 'manual', ...init });
  const text = await response.text();
  return { response, text, json: () => JSON.parse(text) };
}

try {
  const health = await get('/api/health');
  const ai = health.response.ok ? health.json().ai : undefined;
  check(
    'GET /api/health answers 200',
    health.response.status === 200,
    String(health.response.status),
  );
  check(
    'users bring their own keys (keySource=user)',
    ai?.keySource === 'user',
    JSON.stringify(ai),
  );
  check(
    'API responses are never cached',
    health.response.headers.get('cache-control') === 'no-store',
  );

  const page = await get('/');
  const headers = page.response.headers;
  const csp = headers.get('content-security-policy') ?? '';
  check(
    'GET / serves the app',
    page.response.status === 200 && page.text.includes('<div id="root">'),
  );
  check(
    'Content-Security-Policy is strict',
    csp.includes("default-src 'self'") &&
      csp.includes("frame-ancestors 'none'") &&
      !csp.includes('unsafe-eval'),
  );
  check('X-Content-Type-Options: nosniff', headers.get('x-content-type-options') === 'nosniff');
  check('X-Frame-Options: DENY', headers.get('x-frame-options') === 'DENY');
  check('Referrer-Policy: no-referrer', headers.get('referrer-policy') === 'no-referrer');
  if (https) {
    check(
      'HSTS over HTTPS (set TRUST_PROXY=true behind a proxy)',
      (headers.get('strict-transport-security') ?? '').includes('max-age='),
    );
  } else if (!local) {
    check('served over HTTPS (required in production)', false, 'base URL is http://');
  }
  check(
    'Google sign-in pop-ups keep working (COOP same-origin-allow-popups)',
    headers.get('cross-origin-opener-policy') === 'same-origin-allow-popups',
    headers.get('cross-origin-opener-policy') ?? 'missing',
  );

  const appPage = await get('/app');
  check(
    'GET /app serves the app (client-side page)',
    appPage.response.status === 200 && appPage.text.includes('<div id="root">'),
    String(appPage.response.status),
  );

  const asset = page.text.match(/\/assets\/[^"]+\.js/)?.[0];
  if (asset) {
    const assetResponse = await get(asset);
    check(
      'hashed assets are cached immutably',
      (assetResponse.response.headers.get('cache-control') ?? '').includes('immutable'),
    );
  } else {
    check('page references a hashed script', false);
  }

  const dotfile = await get('/.env');
  check(
    'dotfiles are never served',
    dotfile.response.status === 404 || dotfile.response.status === 403,
    String(dotfile.response.status),
  );

  const review = await get('/api/review', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ original: 'a\n', modified: 'b\n', fileName: 'smoke.ts' }),
  });
  const reviewCode = review.response.status === 401 ? review.json().error?.code : undefined;
  check(
    'a review without signing in is refused (401 AUTH_REQUIRED)',
    reviewCode === 'AUTH_REQUIRED',
    `${review.response.status} ${reviewCode ?? ''}`,
  );
  const forged = await get('/api/compare', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer not.a.token' },
    body: JSON.stringify({ original: 'a', modified: 'b', fileName: 'smoke.ts' }),
  });
  check(
    'an invalid token is refused (401 INVALID_TOKEN)',
    forged.response.status === 401 && forged.json().error?.code === 'INVALID_TOKEN',
    String(forged.response.status),
  );
  check('no server key is configured', ai?.configured === false);
} catch (error) {
  check('the deployment answers', false, error instanceof Error ? error.message : String(error));
}

let failed = 0;
for (const { name, ok, detail } of results) {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${detail})` : ''}`);
}
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
