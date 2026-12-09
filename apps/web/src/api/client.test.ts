import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, compareCode, fetchHealth } from './client';

function mockFetch(impl: () => Promise<Response>): void {
  vi.stubGlobal('fetch', vi.fn(impl));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('fetchHealth', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the parsed health response', async () => {
    const health = {
      status: 'ok',
      service: 'api',
      uptimeSeconds: 3,
      timestamp: '2026-01-01T00:00:00.000Z',
    };
    mockFetch(() => Promise.resolve(jsonResponse(health)));

    await expect(fetchHealth()).resolves.toEqual(health);
  });

  it('surfaces the API error code and message for error responses', async () => {
    mockFetch(() =>
      Promise.resolve(jsonResponse({ error: { code: 'NOT_FOUND', message: 'nope' } }, 404)),
    );

    await expect(fetchHealth()).rejects.toMatchObject({
      name: 'ApiClientError',
      code: 'NOT_FOUND',
      message: 'nope',
      status: 404,
    });
  });

  it('reports a generic HTTP error when the error body is not in the shared shape', async () => {
    mockFetch(() => Promise.resolve(new Response('<html>Bad gateway</html>', { status: 502 })));

    await expect(fetchHealth()).rejects.toMatchObject({ code: 'HTTP_ERROR', status: 502 });
  });

  it('rejects a 200 response whose body does not match the contract', async () => {
    mockFetch(() => Promise.resolve(jsonResponse({ status: 'ok' })));

    await expect(fetchHealth()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('reports network failures as NETWORK_ERROR', async () => {
    mockFetch(() => Promise.reject(new TypeError('Failed to fetch')));

    const error: unknown = await fetchHealth().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).toMatchObject({ code: 'NETWORK_ERROR' });
  });
});

describe('compareCode', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const validDiff = {
    fileName: null,
    language: null,
    hasChanges: false,
    minimal: true,
    contextLines: 3,
    original: { lineCount: 0, lineEnding: 'none', endsWithNewline: false },
    modified: { lineCount: 0, lineEnding: 'none', endsWithNewline: false },
    stats: { additions: 0, deletions: 0, hunks: 0 },
    hunks: [],
  };

  it('POSTs the request as JSON and returns the validated diff', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse(validDiff)));
    vi.stubGlobal('fetch', fetchMock);

    await expect(compareCode({ original: 'a', modified: 'b' })).resolves.toEqual(validDiff);

    const [url, init] = (fetchMock.mock.calls[0] ?? []) as unknown as [string, RequestInit];
    expect(url).toBe('/api/compare');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json' });
    expect(typeof init.body).toBe('string');
    expect(JSON.parse(init.body as string)).toEqual({ original: 'a', modified: 'b' });
  });

  it('rejects a diff whose line numbers violate the contract', async () => {
    const badDiff = {
      ...validDiff,
      hasChanges: true,
      hunks: [
        {
          oldStart: 1,
          oldLines: 1,
          newStart: 1,
          newLines: 0,
          lines: [{ type: 'removed', content: 'x', oldLineNumber: 1, newLineNumber: 1 }],
        },
      ],
    };
    mockFetch(() => Promise.resolve(jsonResponse(badDiff)));

    await expect(compareCode({ original: 'x', modified: '' })).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });

  it('propagates aborts instead of converting them to API errors', async () => {
    mockFetch(() => Promise.reject(new DOMException('Aborted', 'AbortError')));

    await expect(compareCode({ original: 'a', modified: 'b' })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
