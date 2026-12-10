import { describe, expect, it, vi } from 'vitest';
import {
  createMemoryStore,
  createUpstashStore,
  hashedId,
  withMemoryFallback,
} from './rate-limit-store.js';

describe('memory store', () => {
  it('counts per key within a window and starts again after it', async () => {
    let time = 0;
    const store = createMemoryStore(() => time);
    expect(await store.hit('a', 1000)).toBe(1);
    expect(await store.hit('a', 1000)).toBe(2);
    expect(await store.hit('b', 1000)).toBe(1);
    time = 1000;
    expect(await store.hit('a', 1000)).toBe(1);
  });
});

describe('Upstash store (REST)', () => {
  it('sends INCR and PEXPIRE in one pipeline and returns the count', async () => {
    const fetchMock = vi.fn((_url: string, _init: RequestInit) =>
      Promise.resolve(new Response(JSON.stringify([{ result: 3 }, { result: 1 }]))),
    );
    const store = createUpstashStore({
      url: 'https://example.upstash.io/',
      token: 'test-token-not-real',
      fetch: fetchMock as unknown as typeof fetch,
    });
    expect(await store.hit('rl:key', 60_000)).toBe(3);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('https://example.upstash.io/pipeline');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer test-token-not-real');
    expect(JSON.parse(init?.body as string)).toEqual([
      ['INCR', 'rl:key'],
      ['PEXPIRE', 'rl:key', '60000'],
    ]);
  });

  it('reports a failing store as an error', async () => {
    const store = createUpstashStore({
      url: 'https://example.upstash.io',
      token: 't',
      fetch: () => Promise.resolve(new Response('nope', { status: 500 })),
    });
    await expect(store.hit('k', 1000)).rejects.toThrow('500');
  });
});

describe('fallback', () => {
  it('counts in memory while the shared store is down, and reports it', async () => {
    const onError = vi.fn();
    const store = withMemoryFallback(
      { kind: 'upstash', hit: () => Promise.reject(new Error('down')) },
      onError,
    );
    expect(await store.hit('k', 60_000)).toBe(1);
    expect(await store.hit('k', 60_000)).toBe(2);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});

it('keys hold a one-way hash of the user ID, never the ID itself', () => {
  expect(hashedId('user-a')).not.toContain('user-a');
  expect(hashedId('user-a')).toBe(hashedId('user-a'));
  expect(hashedId('user-a')).not.toBe(hashedId('user-b'));
});
