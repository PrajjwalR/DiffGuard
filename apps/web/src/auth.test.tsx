import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuthedRoutes from './AuthedRoutes';
import { aiKeyStore } from './byok/key-store';
import { Root } from './Root';
import { navigate, safeNextPath } from './router';
import { createFakeAuth } from './test/fake-auth';

const HEALTH = {
  status: 'ok',
  service: 'api',
  uptimeSeconds: 1,
  timestamp: '2026-01-01T00:00:00.000Z',
  ai: { provider: 'gemini', model: 'gemini-3.5-flash-lite', configured: false, keySource: 'user' },
};

/** Records each API call's Authorization header; answers only the health check. */
function mockApi() {
  const authHeaders: (string | null)[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      authHeaders.push(new Headers(init?.headers).get('Authorization'));
      const url = input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/api/health')) {
        return Promise.resolve(
          new Response(JSON.stringify(HEALTH), { headers: { 'Content-Type': 'application/json' } }),
        );
      }
      return Promise.reject(new Error(`Unexpected request to ${url}`));
    }),
  );
  return authHeaders;
}

function go(path: string) {
  act(() => {
    navigate(path, { replace: true });
  });
}

function renderAuthed(fake: ReturnType<typeof createFakeAuth>) {
  return render(<AuthedRoutes loadService={() => Promise.resolve(fake.service)} />);
}

const path = () => window.location.pathname + window.location.search;

beforeEach(() => {
  window.scrollTo = vi.fn();
  mockApi();
});

afterEach(() => {
  go('/');
  aiKeyStore.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('landing page', () => {
  it('offers sign-up and log-in when accounts are configured', () => {
    vi.stubEnv('VITE_FIREBASE_API_KEY', 'demo-key');
    vi.stubEnv('VITE_FIREBASE_AUTH_DOMAIN', 'demo.firebaseapp.com');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'demo-diffguard');
    vi.stubEnv('VITE_FIREBASE_APP_ID', '1:1:web:1');
    render(<Root />);

    expect(
      screen.getByRole('heading', { level: 1, name: /review code changes with evidence/i }),
    ).toBeInTheDocument();
    const nav = screen.getByRole('banner');
    expect(within(nav).getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login');
    expect(within(nav).getByRole('link', { name: 'Sign up' })).toHaveAttribute('href', '/signup');
    expect(screen.getAllByRole('link', { name: /github/i })[0]).toHaveAttribute(
      'href',
      'https://github.com/PrajjwalR/DiffGuard',
    );
    expect(screen.getAllByRole('link', { name: /privacy/i }).length).toBeGreaterThan(0);
  });

  it('links straight to the reviewer in local mode (no Firebase configuration)', () => {
    render(<Root />);
    expect(screen.queryByRole('link', { name: 'Sign up' })).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('banner')).getByRole('link', { name: 'Open app' }),
    ).toHaveAttribute('href', '/app');
  });

  it('navigates without a page load and shows "not found" for unknown paths', async () => {
    render(<Root />);
    go('/no-such-page');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: /home page/i }));
    expect(path()).toBe('/');
  });
});

describe('protected reviewer', () => {
  it('sends signed-out visitors to log in, then back to the app', async () => {
    const fake = createFakeAuth();
    fake.addAccount('ada@example.com', 'correct horse battery');
    go('/app');
    renderAuthed(fake);

    await waitFor(() => {
      expect(path()).toBe('/login?next=%2Fapp');
    });
    await userEvent.type(screen.getByLabelText('Email'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'correct horse battery');
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }));

    await waitFor(() => {
      expect(path()).toBe('/app');
    });
    expect(await screen.findByRole('button', { name: /account: ada@example.com/i })).toBeVisible();
  });

  it('shows a clear error for a wrong password and stays on the page', async () => {
    const fake = createFakeAuth();
    fake.addAccount('ada@example.com', 'correct horse battery');
    go('/login');
    renderAuthed(fake);

    await userEvent.type(await screen.findByLabelText('Email'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'wrong password');
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The email or password is not correct.',
    );
    expect(path()).toBe('/login');
  });

  it('requires a verified email before the app opens', async () => {
    const fake = createFakeAuth();
    go('/signup');
    renderAuthed(fake);

    await userEvent.type(await screen.findByLabelText('Email'), 'new@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'short');
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('at least 8 characters');

    await userEvent.type(screen.getByLabelText('Password'), ' but longer now');
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() => {
      expect(path()).toBe('/verify-email');
    });
    expect(fake.calls).toContain('sendEmailVerification');

    // Going to the app directly does not get around verification.
    go('/app');
    await waitFor(() => {
      expect(path()).toBe('/verify-email');
    });

    await userEvent.click(await screen.findByRole('button', { name: 'I have verified my email' }));
    expect(await screen.findByRole('status')).toHaveTextContent('not verified yet');

    await userEvent.click(screen.getByRole('button', { name: 'Resend email' }));
    expect(await screen.findByRole('button', { name: /resend email \(60 s\)/i })).toBeDisabled();

    fake.verifyEmail('new@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'I have verified my email' }));
    await waitFor(() => {
      expect(path()).toBe('/app');
    });
  });

  it('signs in with Google (verified by Google) and sends the ID token with API calls', async () => {
    const fake = createFakeAuth();
    const authHeaders = mockApi();
    go('/login');
    renderAuthed(fake);

    await userEvent.click(await screen.findByRole('button', { name: 'Continue with Google' }));
    await waitFor(() => {
      expect(path()).toBe('/app');
    });
    await screen.findByRole('button', { name: /account: google.user@example.com/i });
    await waitFor(() => {
      expect(authHeaders).toContain('Bearer token-for-uid-1');
    });
  });

  it('never follows a "next" address to another site', () => {
    expect(safeNextPath('/app')).toBe('/app');
    expect(safeNextPath('//evil.example/app')).toBe('/app');
    expect(safeNextPath('https://evil.example')).toBe('/app');
    expect(safeNextPath('/\\evil.example')).toBe('/app');
    expect(safeNextPath(null)).toBe('/app');
  });

  it('opens the reviewer without an account in local mode', async () => {
    go('/app');
    render(<AuthedRoutes loadService={() => Promise.resolve(null)} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'DiffGuard' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /account/i })).not.toBeInTheDocument();
  });
});

describe('account', () => {
  async function signedInAt(fake: ReturnType<typeof createFakeAuth>) {
    fake.addAccount('ada@example.com', 'correct horse battery');
    await fake.service.signIn('ada@example.com', 'correct horse battery');
    go('/app');
    renderAuthed(fake);
    await userEvent.click(await screen.findByRole('button', { name: /account: ada@example.com/i }));
  }

  it('logs out, forgetting every AI key, and returns to the home page', async () => {
    const fake = createFakeAuth();
    aiKeyStore.save({
      provider: 'gemini',
      apiKey: 'test-key-not-real-0000',
      model: 'm',
      models: [],
    });
    aiKeyStore.save({
      provider: 'openai',
      apiKey: 'test-key-not-real-1111',
      model: 'gpt-5',
      models: [],
    });
    await signedInAt(fake);

    await userEvent.click(screen.getByRole('button', { name: 'Log out' }));
    await waitFor(() => {
      expect(fake.calls).toContain('signOut');
    });
    expect(aiKeyStore.get()).toBeNull();
    expect(aiKeyStore.state().keys).toEqual({});
    expect(path()).toBe('/');
  });

  it('deletes the account only after confirmation and re-entering the password', async () => {
    const fake = createFakeAuth();
    await signedInAt(fake);
    await userEvent.click(screen.getByRole('button', { name: 'Delete account…' }));

    const dialog = screen.getByRole('dialog', { name: 'Delete your account' });
    const remove = within(dialog).getByRole('button', { name: 'Delete account' });
    expect(remove).toBeDisabled();

    await userEvent.type(within(dialog).getByLabelText(/confirm with your password/i), 'nope');
    await userEvent.click(within(dialog).getByRole('checkbox'));
    await userEvent.click(remove);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('not correct');
    expect(fake.accounts.has('ada@example.com')).toBe(true);

    const password = within(dialog).getByLabelText(/confirm with your password/i);
    await userEvent.clear(password);
    await userEvent.type(password, 'correct horse battery');
    await userEvent.click(remove);

    await waitFor(() => {
      expect(path()).toBe('/?account=deleted');
    });
    expect(fake.calls).toContain('reauthenticate:password');
    expect(fake.calls).toContain('deleteAccount:ada@example.com');
    expect(fake.accounts.has('ada@example.com')).toBe(false);
  });

  it('confirms the reset email without revealing whether the account exists', async () => {
    const fake = createFakeAuth();
    go('/reset-password');
    renderAuthed(fake);

    await userEvent.type(await screen.findByLabelText('Email'), 'someone@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'If an account exists for someone@example.com',
    );
    expect(fake.calls).toContain('sendPasswordReset:someone@example.com');
  });
});
