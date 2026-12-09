import type { DiffResult, ReviewResult } from '@ai-code-reviewer/shared';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { aiKeyStore } from './byok/key-store';

/** Bring Your Own Key in the browser (ADR-057). */

const KEY = 'test-key-browser-not-real-0000';
const BAD_KEY = 'test-key-revoked-not-real-1111';

const DIFF: DiffResult = {
  fileName: 'total.js',
  language: 'javascript',
  hasChanges: true,
  minimal: true,
  contextLines: 3,
  original: { lineCount: 1, lineEnding: 'lf', endsWithNewline: true },
  modified: { lineCount: 1, lineEnding: 'lf', endsWithNewline: true },
  stats: { additions: 1, deletions: 1, hunks: 1 },
  hunks: [
    {
      oldStart: 1,
      oldLines: 1,
      newStart: 1,
      newLines: 1,
      lines: [
        { type: 'removed', content: 'a', oldLineNumber: 1, newLineNumber: null },
        { type: 'added', content: 'b', oldLineNumber: null, newLineNumber: 1 },
      ],
    },
  ],
};

const RESULT: ReviewResult = {
  status: 'completed',
  summary: {
    overallAssessment: 'No defects found.',
    majorRisk: null,
    totalFindings: 0,
    bySeverity: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
    missingContext: [],
    requestedFiles: [],
  },
  findings: [],
  metadata: {
    fileName: 'total.js',
    language: 'javascript',
    scope: 'diff_only',
    context: null,
    repository: null,
    focus: 'general',
    changes: [],
    analysisComplete: true,
    discardedFindings: 0,
    limitations: [],
    providerCalls: 1,
    provider: 'gemini',
    model: 'gemini-3.5-flash-lite',
    promptVersion: 'review-v2',
    durationMs: 5,
  },
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const urlOf = (input: RequestInfo | URL) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

interface Sent {
  path: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

function mockApi(review: () => Response = () => json(RESULT)) {
  const sent: Sent[] = [];
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    const path = new URL(url, 'http://localhost').pathname;
    sent.push({
      path,
      url,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === 'string' ? init.body : '',
    });
    if (path === '/api/health') {
      return Promise.resolve(
        json({
          status: 'ok',
          service: 'api',
          uptimeSeconds: 1,
          timestamp: '2026-01-01T00:00:00Z',
          ai: {
            provider: 'gemini',
            model: 'gemini-3.5-flash-lite',
            configured: false,
            keySource: 'user',
          },
        }),
      );
    }
    if (path === '/api/compare') return Promise.resolve(json(DIFF));
    if (path === '/api/provider/check') {
      const key = new Headers(init?.headers).get('x-ai-api-key');
      return Promise.resolve(
        key === KEY
          ? json({
              provider: 'gemini',
              models: [
                { id: 'gemini-3.5-pro', label: 'Gemini 3.5 Pro' },
                { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
              ],
            })
          : json(
              {
                error: {
                  code: 'INVALID_API_KEY',
                  message:
                    'The provider rejected this API key. Check that you copied the whole key and that it is active.',
                  retryable: false,
                },
              },
              401,
            ),
      );
    }
    if (path === '/api/review') return Promise.resolve(review());
    return Promise.reject(new Error(`Unexpected request to ${path}`));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { sent };
}

async function compare(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByLabelText('Original (version A)'));
  await user.paste('const a = 1;\n');
  await user.click(screen.getByLabelText('Modified (version B)'));
  await user.paste('const a = 2;\n');
  await user.type(screen.getByLabelText(/File name/), 'total.js');
  await user.click(screen.getByRole('button', { name: 'Compare' }));
  await screen.findByRole('region', { name: 'Comparison result' });
}

const review = () => screen.getByRole('region', { name: 'AI review' });

async function addKey(user: ReturnType<typeof userEvent.setup>, key = KEY) {
  await user.click(await screen.findByRole('button', { name: /Add your API key$/ }));
  const dialog = screen.getByRole('dialog', { name: 'AI provider' });
  await user.type(within(dialog).getByLabelText('Google Gemini API key'), key);
  await user.click(within(dialog).getByRole('button', { name: 'Check key' }));
  return dialog;
}

describe('Bring Your Own Key (ADR-057)', () => {
  afterEach(() => {
    aiKeyStore.set(null);
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('asks for a key before reviewing, and sends nothing until there is one', async () => {
    const api = mockApi();
    const user = userEvent.setup();
    render(<App />);
    await compare(user);
    expect(within(review()).getByRole('button', { name: 'Review with AI' })).toBeDisabled();
    expect(
      within(review()).getByRole('button', { name: 'Add your API key to review' }),
    ).toBeEnabled();
    expect(api.sent.some((request) => request.path === '/api/review')).toBe(false);
  });

  it('checks a key, picks the suggested model, and reviews with the key in headers only', async () => {
    const api = mockApi();
    const user = userEvent.setup();
    render(<App />);
    await compare(user);

    const dialog = await addKey(user);
    expect(
      await within(dialog).findByText(/The key works: 2 models available/),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Model')).toHaveValue('gemini-3.5-flash-lite');
    await user.click(within(dialog).getByRole('button', { name: 'Use this key' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    // The top bar names the provider and model, never the key.
    const status = screen.getByRole('button', { name: /AI provider settings. Using your key/ });
    expect(status).toHaveTextContent('Google Gemini');
    expect(status).toHaveTextContent('gemini-3.5-flash-lite');
    expect(document.body).not.toHaveTextContent(KEY);

    await user.click(within(review()).getByRole('button', { name: 'Review with AI' }));
    await within(review()).findByText('No issues found in the reviewed change');

    const check = api.sent.find((request) => request.path === '/api/provider/check');
    const reviewRequest = api.sent.find((request) => request.path === '/api/review');
    for (const request of [check, reviewRequest]) {
      expect(request?.headers['x-ai-api-key']).toBe(KEY);
      expect(request?.headers['x-ai-provider']).toBe('gemini');
      expect(request?.url).not.toContain(KEY);
      expect(request?.body).not.toContain(KEY);
    }
    expect(reviewRequest?.headers['x-ai-model']).toBe('gemini-3.5-flash-lite');
    // Requests that need no AI never carry the key.
    for (const request of api.sent.filter((r) =>
      ['/api/health', '/api/compare'].includes(r.path),
    )) {
      expect(request.headers['x-ai-api-key']).toBeUndefined();
    }
  });

  it('never writes the key to browser storage or cookies', async () => {
    mockApi();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const user = userEvent.setup();
    render(<App />);
    const dialog = await addKey(user);
    await within(dialog).findByText(/The key works/);
    await user.click(within(dialog).getByRole('button', { name: 'Use this key' }));

    for (const [, value] of setItem.mock.calls) expect(String(value)).not.toContain(KEY);
    for (const storage of [localStorage, sessionStorage]) {
      for (let i = 0; i < storage.length; i++) {
        expect(storage.getItem(storage.key(i) ?? '') ?? '').not.toContain(KEY);
      }
    }
    expect(document.cookie).not.toContain(KEY);
    expect(window.location.href).not.toContain(KEY);
    setItem.mockRestore();
  });

  it('shows a rejected key clearly and does not keep it', async () => {
    mockApi();
    const user = userEvent.setup();
    render(<App />);
    const dialog = await addKey(user, BAD_KEY);
    expect(
      await within(dialog).findByText(/The provider rejected this API key/),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Use this key' })).toBeNull();
    expect(within(dialog).getByLabelText('Google Gemini API key')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(aiKeyStore.get()).toBeNull();
  });

  it('removes the key, after which reviews need a key again', async () => {
    mockApi();
    const user = userEvent.setup();
    render(<App />);
    await compare(user);
    const dialog = await addKey(user);
    await within(dialog).findByText(/The key works/);
    await user.click(within(dialog).getByRole('button', { name: 'Use this key' }));
    expect(within(review()).getByRole('button', { name: 'Review with AI' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: /AI provider settings/ }));
    const again = screen.getByRole('dialog', { name: 'AI provider' });
    expect(within(again).getByText(/Using your/)).toBeInTheDocument();
    expect(again).not.toHaveTextContent(KEY);
    await user.click(within(again).getByRole('button', { name: 'Remove key' }));
    expect(aiKeyStore.get()).toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(review()).getByRole('button', { name: 'Review with AI' })).toBeDisabled();
  });

  it('offers the key settings when the provider rejects the key during a review', async () => {
    mockApi(() =>
      json(
        {
          error: {
            code: 'PROVIDER_AUTH_FAILED',
            message:
              'The AI provider rejected your API key. Check or replace it in AI provider settings.',
            retryable: false,
          },
        },
        401,
      ),
    );
    const user = userEvent.setup();
    render(<App />);
    await compare(user);
    const dialog = await addKey(user);
    await within(dialog).findByText(/The key works/);
    await user.click(within(dialog).getByRole('button', { name: 'Use this key' }));
    await user.click(within(review()).getByRole('button', { name: 'Review with AI' }));

    expect(await within(review()).findByRole('alert')).toHaveTextContent('rejected your API key');
    await user.click(within(review()).getByRole('button', { name: 'AI provider settings' }));
    expect(screen.getByRole('dialog', { name: 'AI provider' })).toBeInTheDocument();
  });

  it('moves focus to "Use this key" after a successful check, and Esc still closes', async () => {
    mockApi();
    const user = userEvent.setup();
    render(<App />);
    const dialog = await addKey(user);
    await within(dialog).findByText(/The key works/);
    expect(within(dialog).getByRole('button', { name: 'Use this key' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps keyboard focus inside the dialog and returns it on close', async () => {
    mockApi();
    const user = userEvent.setup();
    render(<App />);
    const opener = await screen.findByRole('button', { name: /Add your API key$/ });
    await user.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'AI provider' });
    expect(within(dialog).getByLabelText('Google Gemini API key')).toHaveFocus();
    for (let i = 0; i < 12; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });
});
