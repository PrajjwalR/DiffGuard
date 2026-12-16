import type { DiffResult, ReviewResult } from '@ai-code-reviewer/shared';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { aiKeyStore } from './byok/key-store';

/** Bring Your Own Key in the browser (ADR-057). */

const KEY = 'test-key-browser-not-real-0000';
const BAD_KEY = 'test-key-revoked-not-real-1111';
const OPENAI_KEY = 'test-key-openai-not-real-2222';
const ROUTER_KEY = 'test-key-openrouter-not-real-3333';
const OPENAI_MODELS = [
  { id: 'gpt-5.2', label: 'gpt-5.2', contextWindow: 400_000 },
  { id: 'gpt-5-mini', label: 'gpt-5-mini' },
];
const ROUTER_MODELS = Array.from({ length: 30 }, (_, index) => ({
  id: `vendor-${String(index)}/model-${String(index)}`,
  label: `Vendor ${String(index)}: Model ${String(index)}`,
}));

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
      const provider = new Headers(init?.headers).get('x-ai-provider');
      if (key === OPENAI_KEY && provider === 'openai') {
        return Promise.resolve(json({ provider: 'openai', models: OPENAI_MODELS }));
      }
      if (key === ROUTER_KEY && provider === 'openrouter') {
        return Promise.resolve(json({ provider: 'openrouter', models: ROUTER_MODELS }));
      }
      return Promise.resolve(
        key === KEY && provider === 'gemini'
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
    aiKeyStore.clear();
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

  it('keeps password managers from filling the key field with a site password', async () => {
    mockApi();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: /Add your API key$/ }));
    const field = screen.getByLabelText('Google Gemini API key');
    expect(field).toHaveAttribute('autocomplete', 'new-password');
    expect(field).toHaveAttribute('data-1p-ignore');
  });

  describe('several providers (ADR-063)', () => {
    async function addProviderKey(
      user: ReturnType<typeof userEvent.setup>,
      providerName: string,
      key: string,
    ) {
      const dialog = screen.getByRole('dialog', { name: 'AI provider' });
      await user.click(within(dialog).getByRole('radio', { name: new RegExp(providerName) }));
      await user.type(within(dialog).getByLabelText(`${providerName} API key`), key);
      await user.click(within(dialog).getByRole('button', { name: 'Check key' }));
      await within(dialog).findByText(/The key works/);
      return dialog;
    }

    it('offers all ten providers, each with a link to create a key', async () => {
      mockApi();
      const user = userEvent.setup();
      render(<App />);
      await user.click(await screen.findByRole('button', { name: /Add your API key$/ }));
      const dialog = screen.getByRole('dialog', { name: 'AI provider' });
      const radios = within(dialog).getAllByRole('radio');
      expect(radios).toHaveLength(10);
      expect(within(dialog).getByRole('radio', { name: /Google Gemini/ })).toBeChecked();
      await user.click(within(dialog).getByRole('radio', { name: /Mistral AI/ }));
      expect(within(dialog).getByRole('link', { name: 'Create a Mistral AI key' })).toHaveAttribute(
        'href',
        'https://console.mistral.ai/api-keys',
      );
      expect(within(dialog).getByLabelText('Mistral AI API key')).toBeInTheDocument();
    });

    it('checks an OpenAI key with the OpenAI provider header and preselects a fitting model', async () => {
      const { sent } = mockApi();
      const user = userEvent.setup();
      render(<App />);
      await user.click(await screen.findByRole('button', { name: /Add your API key$/ }));
      const dialog = await addProviderKey(user, 'OpenAI', OPENAI_KEY);
      const check = sent.find((request) => request.path === '/api/provider/check');
      expect(check?.headers['x-ai-provider']).toBe('openai');
      expect(check?.headers['x-ai-api-key']).toBe(OPENAI_KEY);
      expect(check?.url).not.toContain(OPENAI_KEY);
      expect(within(dialog).getByLabelText('Model')).toHaveValue('gpt-5-mini');
      await user.selectOptions(within(dialog).getByLabelText('Model'), 'gpt-5.2');
      expect(within(dialog).getByText(/Context window: 391K tokens/)).toBeInTheDocument();
    });

    it('keeps one key per provider in memory and switches between them', async () => {
      const { sent } = mockApi();
      const user = userEvent.setup();
      render(<App />);
      await compare(user);
      const dialog = await addKey(user);
      await within(dialog).findByText(/The key works/);
      await user.click(within(dialog).getByRole('button', { name: 'Use this key' }));

      await user.click(screen.getByRole('button', { name: /AI provider settings/ }));
      const second = await addProviderKey(user, 'OpenAI', OPENAI_KEY);
      await user.click(within(second).getByRole('button', { name: 'Use this key' }));
      expect(screen.getByRole('button', { name: /Using your key/ })).toHaveTextContent('OpenAI');

      await user.click(within(review()).getByRole('button', { name: 'Review with AI' }));
      await within(review()).findByText('No issues found in the reviewed change');
      const withOpenAi = sent.filter((request) => request.path === '/api/review').at(-1);
      expect(withOpenAi?.headers['x-ai-provider']).toBe('openai');
      expect(withOpenAi?.headers['x-ai-api-key']).toBe(OPENAI_KEY);
      expect(withOpenAi?.headers['x-ai-model']).toBe('gpt-5-mini');

      // Switch back to Gemini without re-entering its key.
      await user.click(screen.getByRole('button', { name: /AI provider settings/ }));
      const again = screen.getByRole('dialog', { name: 'AI provider' });
      expect(within(again).getByRole('radio', { name: /OpenAI.*In use/ })).toBeChecked();
      await user.click(within(again).getByRole('radio', { name: /Google Gemini.*Key added/ }));
      await user.click(
        within(again).getByRole('button', { name: 'Use Google Gemini for reviews' }),
      );
      expect(aiKeyStore.get()?.provider).toBe('gemini');
      expect(again).not.toHaveTextContent(KEY);
      expect(again).not.toHaveTextContent(OPENAI_KEY);
      await user.keyboard('{Escape}');

      await user.click(within(review()).getByRole('button', { name: 'Review again' }));
      await within(review()).findByText('No issues found in the reviewed change');
      const afterSwitch = sent.filter((request) => request.path === '/api/review').at(-1);
      expect(afterSwitch?.headers['x-ai-provider']).toBe('gemini');
      expect(afterSwitch?.headers['x-ai-api-key']).toBe(KEY);
      expect(afterSwitch?.body).not.toContain(OPENAI_KEY);
    });

    it('removing the active key falls back to another key; removing the last needs a new one', async () => {
      mockApi();
      const user = userEvent.setup();
      render(<App />);
      await compare(user);
      const dialog = await addKey(user);
      await within(dialog).findByText(/The key works/);
      await user.click(within(dialog).getByRole('button', { name: 'Use this key' }));
      await user.click(screen.getByRole('button', { name: /AI provider settings/ }));
      const second = await addProviderKey(user, 'OpenAI', OPENAI_KEY);
      await user.click(within(second).getByRole('button', { name: 'Use this key' }));

      await user.click(screen.getByRole('button', { name: /AI provider settings/ }));
      const settings = screen.getByRole('dialog', { name: 'AI provider' });
      await user.click(within(settings).getByRole('button', { name: 'Remove key' }));
      expect(aiKeyStore.get()?.provider).toBe('gemini');
      expect(aiKeyStore.state().keys.openai).toBeUndefined();

      await user.click(within(settings).getByRole('radio', { name: /Google Gemini/ }));
      await user.click(within(settings).getByRole('button', { name: 'Remove key' }));
      expect(aiKeyStore.get()).toBeNull();
      await user.keyboard('{Escape}');
      expect(within(review()).getByRole('button', { name: 'Review with AI' })).toBeDisabled();
    });

    it('replaces a provider’s key after a new check', async () => {
      mockApi();
      const user = userEvent.setup();
      render(<App />);
      const dialog = await addKey(user);
      await within(dialog).findByText(/The key works/);
      await user.click(within(dialog).getByRole('button', { name: 'Use this key' }));
      aiKeyStore.save({ ...aiKeyStore.get()!, apiKey: 'test-key-old-not-real-7777' });

      await user.click(screen.getByRole('button', { name: /AI provider settings/ }));
      const again = screen.getByRole('dialog', { name: 'AI provider' });
      await user.type(within(again).getByLabelText('Replace with a new key'), KEY);
      await user.click(within(again).getByRole('button', { name: 'Check key' }));
      await within(again).findByText(/The key works/);
      expect(within(again).getByLabelText('Model for the new key')).toBeInTheDocument();
      await user.click(within(again).getByRole('button', { name: 'Use this key' }));
      expect(aiKeyStore.get()?.apiKey).toBe(KEY);
      expect(Object.keys(aiKeyStore.state().keys)).toEqual(['gemini']);
    });

    it('filters a long model list, and accepts a valid custom model ID only', async () => {
      mockApi();
      const user = userEvent.setup();
      render(<App />);
      await user.click(await screen.findByRole('button', { name: /Add your API key$/ }));
      const dialog = await addProviderKey(user, 'OpenRouter', ROUTER_KEY);
      const select = within(dialog).getByLabelText('Model');
      expect(within(select).getAllByRole('option')).toHaveLength(30);
      await user.type(within(dialog).getByLabelText('Filter models'), 'Model 17');
      expect(
        within(select)
          .getAllByRole('option')
          .map((option) => option.textContent),
      ).toContain('Vendor 17: Model 17 (vendor-17/model-17)');
      expect(within(select).getAllByRole('option').length).toBeLessThanOrEqual(2);

      await user.click(within(dialog).getByRole('button', { name: 'Enter a model ID' }));
      const custom = within(dialog).getByLabelText('Model ID');
      await user.type(custom, '../secret');
      expect(custom).toHaveAttribute('aria-invalid', 'true');
      expect(within(dialog).getByRole('button', { name: 'Use this key' })).toBeDisabled();
      await user.clear(custom);
      await user.type(custom, 'vendor-x/new-model:free');
      expect(within(dialog).getByRole('button', { name: 'Use this key' })).toBeEnabled();
      await user.click(within(dialog).getByRole('button', { name: 'Use this key' }));
      expect(aiKeyStore.get()).toMatchObject({
        provider: 'openrouter',
        model: 'vendor-x/new-model:free',
      });
    });

    it('never writes any provider’s key to browser storage or cookies', async () => {
      mockApi();
      const user = userEvent.setup();
      render(<App />);
      await user.click(await screen.findByRole('button', { name: /Add your API key$/ }));
      const dialog = await addProviderKey(user, 'OpenAI', OPENAI_KEY);
      await user.click(within(dialog).getByRole('button', { name: 'Use this key' }));
      const stored = [
        ...Object.keys(localStorage).map((name) => localStorage.getItem(name) ?? ''),
        ...Object.keys(sessionStorage).map((name) => sessionStorage.getItem(name) ?? ''),
        document.cookie,
        window.location.href,
      ].join('\n');
      expect(stored).not.toContain(OPENAI_KEY);
      expect(document.body).not.toHaveTextContent(OPENAI_KEY);
    });

    it('sends the user to key settings when the provider account is out of credit', async () => {
      mockApi(() =>
        json(
          {
            error: {
              code: 'PROVIDER_QUOTA_EXCEEDED',
              message:
                'Your AI provider account has no credit or quota left. Add credit with your provider, or switch to another key in AI provider settings.',
              retryable: false,
            },
          },
          402,
        ),
      );
      const user = userEvent.setup();
      render(<App />);
      await compare(user);
      const dialog = await addKey(user);
      await within(dialog).findByText(/The key works/);
      await user.click(within(dialog).getByRole('button', { name: 'Use this key' }));
      await user.click(within(review()).getByRole('button', { name: 'Review with AI' }));
      expect(await within(review()).findByRole('alert')).toHaveTextContent('no credit');
      await user.click(within(review()).getByRole('button', { name: 'AI provider settings' }));
      expect(screen.getByRole('dialog', { name: 'AI provider' })).toBeInTheDocument();
    });
  });
});
