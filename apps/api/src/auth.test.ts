import type { AiProvider } from '@ai-code-reviewer/review-engine';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import type { AppDependencies } from './app.js';
import { bearerToken, createEmulatorTokenVerifier } from './auth.js';
import { createTestTokens, TEST_PROJECT_ID } from './test/firebase-tokens.js';

/** Firebase ID token verification on every protected route (ADR-060). */

let tokens: Awaited<ReturnType<typeof createTestTokens>>;
beforeAll(async () => {
  tokens = await createTestTokens();
});

const fakeProvider: AiProvider = {
  name: 'fake',
  model: 'fake-model',
  generateStructured: () =>
    Promise.resolve({
      output: { overallAssessment: 'Fine.', majorRisk: null, findings: [] },
      model: 'fake-model',
    }),
};

function app(dependencies: AppDependencies = {}) {
  const lines: string[] = [];
  const instance = buildApp(
    { LOG_LEVEL: 'debug' },
    {
      auth: tokens.verifier,
      reviewProvider: fakeProvider,
      logStream: { write: (line) => lines.push(line) },
      ...dependencies,
    },
  );
  return { instance, lines };
}

const compare = { original: 'a\n', modified: 'b\n', fileName: 'a.ts' };

const PROTECTED: { method: 'POST'; url: string; payload: Record<string, unknown> }[] = [
  { method: 'POST', url: '/api/compare', payload: compare },
  { method: 'POST', url: '/api/review', payload: compare },
  { method: 'POST', url: '/api/context/prepare', payload: compare },
  {
    method: 'POST',
    url: '/api/investigate',
    payload: { review: compare, finding: {} },
  },
  { method: 'POST', url: '/api/provider/check', payload: {} },
];

describe('protected API routes', () => {
  it('keeps the health check public', async () => {
    const { instance } = app();
    const response = await instance.inject({ method: 'GET', url: '/api/health' });
    await instance.close();
    expect(response.statusCode).toBe(200);
  });

  it.each(PROTECTED)('$url refuses a request without a token (401)', async (route) => {
    const { instance } = app();
    const response = await instance.inject(route);
    await instance.close();
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({
      error: { code: 'AUTH_REQUIRED', message: 'Sign in to use DiffGuard.', retryable: false },
    });
  });

  it('also protects unknown API paths, so they cannot be probed without a token', async () => {
    const { instance } = app();
    const response = await instance.inject({ method: 'GET', url: '/api/nothing-here' });
    await instance.close();
    expect(response.statusCode).toBe(401);
  });

  it('accepts a valid token', async () => {
    const { instance } = app();
    const response = await instance.inject({
      method: 'POST',
      url: '/api/compare',
      payload: compare,
      headers: { authorization: `Bearer ${await tokens.sign()}` },
    });
    await instance.close();
    expect(response.statusCode).toBe(200);
  });

  const invalid: [string, () => Promise<string>][] = [
    ['signed with another key', () => tokens.sign({}, { key: 'wrong' })],
    ['expired', () => tokens.sign({}, { issuedAtS: 1_000_000, expiresInS: 3600 })],
    ['for another project (audience)', () => tokens.sign({ aud: 'someone-elses-project' })],
    ['from another issuer', () => tokens.sign({ iss: 'https://evil.example' })],
    ['without a subject', () => tokens.sign({ sub: '' })],
    ['with a subject over 128 characters', () => tokens.sign({ sub: 'x'.repeat(129) })],
    [
      'with a sign-in time in the future',
      () => tokens.sign({ auth_time: Math.floor(Date.now() / 1000) + 3600 }),
    ],
    [
      'unsigned (alg "none")',
      async () => {
        const [, payload] = (await tokens.sign()).split('.');
        return `${Buffer.from('{"alg":"none"}').toString('base64url')}.${payload}.`;
      },
    ],
    [
      'tampered (uid changed after signing)',
      async () => {
        const [header, payload, signature] = (await tokens.sign()).split('.');
        const claims = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString()) as object;
        const forged = Buffer.from(JSON.stringify({ ...claims, sub: 'user-b' })).toString(
          'base64url',
        );
        return `${header}.${forged}.${signature}`;
      },
    ],
    ['not a JWT', () => Promise.resolve('not-a-token')],
  ];

  it.each(invalid)('refuses a token %s with 401 INVALID_TOKEN', async (_name, make) => {
    const token = await make();
    const { instance, lines } = app();
    const response = await instance.inject({
      method: 'POST',
      url: '/api/compare',
      payload: compare,
      headers: { authorization: `Bearer ${token}` },
    });
    await instance.close();
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: { code: 'INVALID_TOKEN' } });
    // Tokens are credentials: never in the logs, even at debug level.
    expect(lines.join('\n')).not.toContain(token);
  });

  it.each(['Basic abc', 'Bearer', 'bearer abc def', `Bearer ${'a'.repeat(9000)}`])(
    'treats a malformed Authorization header (%s) as missing',
    (header) => {
      expect(bearerToken(header)).toBeNull();
    },
  );

  it('requires a verified email (403)', async () => {
    const { instance } = app();
    const response = await instance.inject({
      method: 'POST',
      url: '/api/compare',
      payload: compare,
      headers: { authorization: `Bearer ${await tokens.sign({ email_verified: false })}` },
    });
    await instance.close();
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: { code: 'EMAIL_NOT_VERIFIED' } });
  });

  it('takes the user only from the verified token, never from headers or the body', async () => {
    let seen: unknown;
    const { instance } = app();
    instance.addHook('preHandler', (request, _reply, done) => {
      seen = request.user;
      done();
    });
    await instance.inject({
      method: 'POST',
      url: '/api/compare',
      payload: { ...compare, uid: 'user-b' },
      headers: {
        authorization: `Bearer ${await tokens.sign({ sub: 'user-a' })}`,
        'x-user-id': 'user-b',
      },
    });
    await instance.close();
    expect(seen).toEqual({ uid: 'user-a', emailVerified: true });
  });

  it('never logs the Authorization header', async () => {
    const token = await tokens.sign();
    const { instance, lines } = app();
    await instance.inject({
      method: 'POST',
      url: '/api/compare',
      payload: compare,
      headers: { authorization: `Bearer ${token}` },
    });
    await instance.close();
    expect(lines.join('\n')).not.toContain(token);
  });

  it('leaves the API open without accounts configured (local development)', async () => {
    const instance = buildApp({ LOG_LEVEL: 'silent' });
    const response = await instance.inject({
      method: 'POST',
      url: '/api/compare',
      payload: compare,
    });
    await instance.close();
    expect(response.statusCode).toBe(200);
  });
});

describe('per-user AI limits (ADR-061)', () => {
  it('counts AI requests per verified user, not per network', async () => {
    const { instance } = app({
      hosting: { limits: { perMinute: 1000, aiPerMinute: 2, aiPerDay: 1000, maxConcurrentAi: 10 } },
    });
    const review = async (sub: string) =>
      (
        await instance.inject({
          method: 'POST',
          url: '/api/review',
          payload: compare,
          headers: { authorization: `Bearer ${await tokens.sign({ sub })}` },
        })
      ).statusCode;
    const a = [await review('user-a'), await review('user-a'), await review('user-a')];
    // Same network, different user: their own allowance.
    const b = await review('user-b');
    await instance.close();
    expect(a).toEqual([200, 200, 429]);
    expect(b).toBe(200);
  });

  it('stops a user at the daily limit until the next UTC day', async () => {
    const { instance } = app({
      hosting: { limits: { perMinute: 1000, aiPerMinute: 100, aiPerDay: 1, maxConcurrentAi: 10 } },
    });
    const token = await tokens.sign();
    const send = () =>
      instance.inject({
        method: 'POST',
        url: '/api/review',
        payload: compare,
        headers: { authorization: `Bearer ${token}` },
      });
    expect((await send()).statusCode).toBe(200);
    const second = await send();
    await instance.close();
    expect(second.statusCode).toBe(429);
    expect(second.json()).toMatchObject({
      error: { code: 'DAILY_LIMIT_REACHED', retryable: false },
    });
  });

  it('refuses floods from one network before verifying any token', async () => {
    const { instance } = app({
      hosting: { limits: { perMinute: 2, aiPerMinute: 100, aiPerDay: 100, maxConcurrentAi: 10 } },
    });
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) {
      codes.push(
        (
          await instance.inject({
            method: 'POST',
            url: '/api/compare',
            payload: compare,
            headers: { authorization: 'Bearer junk' },
          })
        ).statusCode,
      );
    }
    await instance.close();
    expect(codes).toEqual([401, 401, 429]);
  });
});

describe('emulator tokens (development and tests only)', () => {
  const unsigned = (claims: Record<string, unknown>) =>
    `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(
      JSON.stringify(claims),
    ).toString('base64url')}.`;
  const now = Math.floor(Date.now() / 1000);
  const valid = {
    iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
    aud: TEST_PROJECT_ID,
    sub: 'emulated-user',
    iat: now,
    exp: now + 3600,
    auth_time: now,
    email_verified: true,
  };
  const verifier = createEmulatorTokenVerifier({ projectId: TEST_PROJECT_ID });

  it('accepts an emulator token for the configured project', async () => {
    await expect(verifier.verify(unsigned(valid))).resolves.toEqual({
      uid: 'emulated-user',
      emailVerified: true,
    });
  });

  it.each([
    ['another project', { aud: 'other' }],
    ['another issuer', { iss: 'https://evil.example' }],
    ['an expired token', { exp: now - 3600 }],
    ['no subject', { sub: '' }],
  ])('refuses %s', async (_name, override) => {
    await expect(verifier.verify(unsigned({ ...valid, ...override }))).rejects.toThrow();
  });

  it('refuses signed tokens (emulator mode never mixes with real ones)', async () => {
    await expect(verifier.verify(await tokens.sign())).rejects.toThrow();
  });
});
