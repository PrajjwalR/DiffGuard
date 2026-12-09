import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { hostnameOf } from './host-check.js';

/** ADR-056: DNS-rebinding protection. */
/**
 * Status of a request that only the host check can refuse: allowed hosts reach the route,
 * which rejects the empty body (400); refused hosts get 403 before any route runs.
 */
async function statusWith(host: string, allowedHosts?: readonly string[]) {
  const app = buildApp({ LOG_LEVEL: 'silent' }, allowedHosts ? { allowedHosts } : {});
  try {
    return await app.inject({
      method: 'POST',
      url: '/api/compare',
      headers: { host },
      payload: {},
    });
  } finally {
    await app.close();
  }
}

describe('host check', () => {
  it.each(['localhost:3001', '127.0.0.1:3001', '127.0.0.1', '[::1]:3001', 'LOCALHOST:5173'])(
    'accepts loopback host %s',
    async (host) => {
      expect((await statusWith(host)).statusCode).toBe(400);
    },
  );

  it.each(['evil.example:3001', 'evil.example', '127.0.0.1.evil.example', '192.168.1.20:3001'])(
    'refuses %j before any route runs',
    async (host) => {
      const response = await statusWith(host);
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({
        error: {
          code: 'HOST_NOT_ALLOWED',
          message: 'This API only answers requests addressed to this computer (localhost).',
        },
      });
    },
  );

  it('refuses rebinding hosts on AI routes too, without reaching the provider', async () => {
    const app = buildApp({ LOG_LEVEL: 'silent' });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/review',
        headers: { host: 'evil.example:3001' },
        payload: { original: 'a\n', modified: 'b\n' },
      });
      expect(response.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('answers platform health checks for any host (no side effects)', async () => {
    const app = buildApp({ LOG_LEVEL: 'silent' });
    try {
      const health = await app.inject({
        method: 'GET',
        url: '/api/health',
        headers: { host: '10.0.3.7:8080' },
      });
      expect(health.statusCode).toBe(200);
      const other = await app.inject({
        method: 'POST',
        url: '/api/health',
        headers: { host: '10.0.3.7:8080' },
      });
      expect(other.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('accepts the configured HOST', async () => {
    expect((await statusWith('reviewer.lan:3001', ['reviewer.lan'])).statusCode).toBe(400);
  });

  it('parses host names', () => {
    expect(hostnameOf('Example.COM:80')).toBe('example.com');
    expect(hostnameOf('[::1]:3001')).toBe('[::1]');
    expect(hostnameOf('::1')).toBe('::1');
    // A missing or empty Host header matches no allowed name.
    expect(hostnameOf(undefined)).toBe('');
    expect(hostnameOf('')).toBe('');
  });
});
