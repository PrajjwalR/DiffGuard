import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiProvider } from '@ai-code-reviewer/review-engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AbuseLimits } from './abuse-limits.js';
import { buildApp } from './app.js';
import { contentSecurityPolicy, inlineScriptHashes } from './hosting.js';

/** Public hosting (ADR-058): static web app, security headers, abuse limits. */

const INLINE = "document.documentElement.dataset.theme = 'dark';";
const PAGE = `<!doctype html><html><head><script>${INLINE}</script><script type="module" src="/assets/app-abc123.js"></script></head><body></body></html>`;
let dist: string;

beforeAll(() => {
  dist = mkdtempSync(join(tmpdir(), 'acr-dist-'));
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'index.html'), PAGE);
  writeFileSync(join(dist, 'assets', 'app-abc123.js'), 'console.log(1);');
  writeFileSync(join(dist, '.env'), 'SECRET=1');
});
afterAll(() => {
  rmSync(dist, { recursive: true, force: true });
});

function hosted(
  options: { trustProxy?: boolean; limits?: AbuseLimits; provider?: AiProvider } = {},
) {
  return buildApp(
    { LOG_LEVEL: 'silent' },
    {
      ...(options.provider ? { reviewProvider: options.provider } : {}),
      hosting: {
        webDistDir: dist,
        ...(options.trustProxy ? { trustProxy: true } : {}),
        ...(options.limits ? { limits: options.limits } : {}),
      },
    },
  );
}

describe('Content Security Policy', () => {
  it('hashes inline scripts only', () => {
    const expected = `'sha256-${createHash('sha256').update(INLINE).digest('base64')}'`;
    expect(inlineScriptHashes(PAGE)).toEqual([expected]);
  });

  it('allows only this origin, GitHub’s API, and the page’s own inline script', () => {
    const csp = contentSecurityPolicy(["'sha256-abc'"]);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self' 'sha256-abc'");
    expect(csp).toContain("connect-src 'self' https://api.github.com");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline/);
    expect(csp).not.toContain('frame-src');
  });

  it('adds only what Firebase sign-in needs when accounts are on (ADR-060)', () => {
    const csp = contentSecurityPolicy(["'sha256-abc'"], {
      firebaseAuthDomain: 'diffguard-demo.firebaseapp.com',
    });
    expect(csp).toContain("script-src 'self' 'sha256-abc' https://apis.google.com");
    expect(csp).toContain(
      "connect-src 'self' https://api.github.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com",
    );
    expect(csp).toContain("frame-src 'self' https://diffguard-demo.firebaseapp.com");
    expect(csp).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline/);
  });

  it('allows a local Auth Emulator only on this machine', () => {
    expect(
      contentSecurityPolicy([], {
        firebaseAuthDomain: 'demo.firebaseapp.com',
        firebaseEmulatorHost: '127.0.0.1:9099',
      }),
    ).toContain('http://127.0.0.1:9099');
    expect(() => contentSecurityPolicy([], { firebaseEmulatorHost: 'evil.example:80' })).toThrow(
      'this machine',
    );
  });

  it('refuses an auth domain that could inject other directives', () => {
    expect(() =>
      contentSecurityPolicy([], { firebaseAuthDomain: "x.com; script-src 'unsafe-inline'" }),
    ).toThrow('Invalid Firebase auth domain');
  });
});

describe('serving the web app', () => {
  it('serves the page with its CSP and security headers', async () => {
    const app = hosted();
    const response = await app.inject({ method: 'GET', url: '/' });
    await app.close();
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('<!doctype html>');
    expect(response.headers['content-security-policy']).toContain(inlineScriptHashes(PAGE)[0]);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    // Google sign-in needs its pop-up window (ADR-060).
    expect(response.headers['cross-origin-opener-policy']).toBe('same-origin-allow-popups');
    expect(response.headers['cache-control']).toBe('no-cache');
    expect(response.headers['strict-transport-security']).toBeUndefined();
  });

  it.each(['/app', '/login', '/signup', '/reset-password', '/verify-email'])(
    'serves the app for the client-side page %s (reload or shared link)',
    async (url) => {
      const app = hosted();
      const response = await app.inject({ method: 'GET', url });
      await app.close();
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain('<!doctype html>');
      expect(response.headers['content-security-policy']).toContain("default-src 'self'");
    },
  );

  it('caches hashed assets for a year', async () => {
    const app = hosted();
    const response = await app.inject({ method: 'GET', url: '/assets/app-abc123.js' });
    await app.close();
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it.each(['/.env', '/../package.json', '/%2e%2e/package.json', '/assets/../../package.json'])(
    'never serves %s',
    async (url) => {
      const app = hosted();
      const response = await app.inject({ method: 'GET', url });
      await app.close();
      expect([403, 404]).toContain(response.statusCode);
      expect(response.body).not.toContain('SECRET=1');
      expect(response.body).not.toContain('"name"');
    },
  );

  it('never lets API responses be cached, and keeps JSON errors for unknown API routes', async () => {
    const app = hosted();
    const health = await app.inject({ method: 'GET', url: '/api/health' });
    const missing = await app.inject({ method: 'GET', url: '/api/nope' });
    await app.close();
    expect(health.headers['cache-control']).toBe('no-store');
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect(missing.headers['cache-control']).toBe('no-store');
  });

  it('sends HSTS only over HTTPS behind a trusted proxy', async () => {
    const trusted = hosted({ trustProxy: true });
    const https = await trusted.inject({
      method: 'GET',
      url: '/',
      headers: { 'x-forwarded-proto': 'https' },
    });
    await trusted.close();
    expect(https.headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');

    const untrusted = hosted();
    const spoofed = await untrusted.inject({
      method: 'GET',
      url: '/',
      headers: { 'x-forwarded-proto': 'https' },
    });
    await untrusted.close();
    expect(spoofed.headers['strict-transport-security']).toBeUndefined();
  });
});

describe('abuse limits', () => {
  const limits = (overrides: Partial<AbuseLimits> = {}): AbuseLimits => ({
    perMinute: 1000,
    aiPerMinute: 1000,
    aiPerDay: 1000,
    maxConcurrentAi: 100,
    ...overrides,
  });
  const review = { original: 'a\n', modified: 'b\n', fileName: 'a.ts' };

  it('limits requests per client per minute, with Retry-After', async () => {
    const app = hosted({ limits: limits({ perMinute: 3 }) });
    const codes: number[] = [];
    let last;
    for (let i = 0; i < 4; i++) {
      last = await app.inject({ method: 'GET', url: '/api/health' });
      codes.push(last.statusCode);
    }
    await app.close();
    expect(codes).toEqual([200, 200, 200, 429]);
    expect(last?.json()).toMatchObject({ error: { code: 'TOO_MANY_REQUESTS', retryable: true } });
    expect(Number(last?.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('limits AI requests more strictly than the rest', async () => {
    const provider: AiProvider = {
      name: 'fake',
      model: 'fake-model',
      generateStructured: () =>
        Promise.resolve({
          output: { overallAssessment: 'Fine.', majorRisk: null, findings: [] },
          model: 'fake-model',
        }),
    };
    const app = hosted({ limits: limits({ aiPerMinute: 2 }), provider });
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) {
      codes.push(
        (await app.inject({ method: 'POST', url: '/api/review', payload: review })).statusCode,
      );
    }
    codes.push((await app.inject({ method: 'GET', url: '/api/health' })).statusCode);
    await app.close();
    expect(codes).toEqual([200, 200, 429, 200]);
  });

  it('caps AI calls in flight and frees the slot when one ends', async () => {
    // Each provider call waits until the test releases it; `calls` tells the test it has started.
    const waiting: (() => void)[] = [];
    let calls = 0;
    let announce: () => void = () => undefined;
    const nextCall = () =>
      new Promise<void>((resolve) => {
        announce = resolve;
      });
    const provider: AiProvider = {
      name: 'fake',
      model: 'fake-model',
      generateStructured: () =>
        new Promise((resolve) => {
          calls += 1;
          waiting.push(() => {
            resolve({
              output: { overallAssessment: 'Fine.', majorRisk: null, findings: [] },
              model: 'fake-model',
            });
          });
          announce();
        }),
    };
    const app = hosted({ limits: limits({ maxConcurrentAi: 1 }), provider });
    let started = nextCall();
    const first = app.inject({ method: 'POST', url: '/api/review', payload: review });
    await started;
    const busy = await app.inject({ method: 'POST', url: '/api/review', payload: review });
    expect(busy.statusCode).toBe(503);
    expect(busy.json()).toMatchObject({ error: { code: 'SERVER_BUSY', retryable: true } });
    expect(calls).toBe(1);
    waiting.shift()?.();
    expect((await first).statusCode).toBe(200);

    started = nextCall();
    const after = app.inject({ method: 'POST', url: '/api/review', payload: review });
    await started;
    waiting.shift()?.();
    expect((await after).statusCode).toBe(200);
    expect(calls).toBe(2);
    await app.close();
  });

  it('cannot be dodged with a spoofed X-Forwarded-For unless the proxy is trusted', async () => {
    const untrusted = hosted({ limits: limits({ perMinute: 1 }) });
    const spoof = (ip: string) =>
      untrusted.inject({ method: 'GET', url: '/api/health', headers: { 'x-forwarded-for': ip } });
    expect((await spoof('1.1.1.1')).statusCode).toBe(200);
    expect((await spoof('2.2.2.2')).statusCode).toBe(429);
    await untrusted.close();

    const trusted = hosted({ trustProxy: true, limits: limits({ perMinute: 1 }) });
    const viaProxy = (ip: string) =>
      trusted.inject({ method: 'GET', url: '/api/health', headers: { 'x-forwarded-for': ip } });
    expect((await viaProxy('1.1.1.1')).statusCode).toBe(200);
    expect((await viaProxy('2.2.2.2')).statusCode).toBe(200);
    expect((await viaProxy('1.1.1.1')).statusCode).toBe(429);
    await trusted.close();
  });
});
