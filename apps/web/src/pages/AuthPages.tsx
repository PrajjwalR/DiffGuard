import { ArrowLeft, Eye, EyeOff, LoaderCircle, MailCheck } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { authErrorMessage, codeOf, isCancelled } from '../auth/errors';
import { BRAND, BrandMark } from '../brand';
import { Link, navigate, safeNextPath, useLocation } from '../router';
import { Button, buttonClassName } from '../ui/Button';
import { Callout } from '../ui/Callout';
import styles from './AuthPages.module.css';

/** Firebase accepts 6; we ask for 8 (NIST SP 800-63B minimum for user-chosen passwords). */
export const MIN_PASSWORD_LENGTH = 8;

/** The centred card every account page uses. */
export function AuthShell({
  title,
  intro,
  children,
  footer,
}: {
  title: string;
  intro?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className={styles.page}>
      <header className={styles.top}>
        <Link to="/" className={styles.brand}>
          <BrandMark />
          <span>{BRAND.name}</span>
        </Link>
      </header>
      <main className={styles.main}>
        <section className={styles.card} aria-labelledby="auth-title">
          <h1 id="auth-title">{title}</h1>
          {intro && <p className={styles.intro}>{intro}</p>}
          {children}
        </section>
        {footer && <p className={styles.footer}>{footer}</p>}
        <p className={styles.legal}>
          <a href={BRAND.privacyPath}>Privacy and security</a>
          <span aria-hidden> · </span>
          <a href={BRAND.repositoryUrl}>Open source on GitHub</a>
        </p>
      </main>
    </div>
  );
}

/** Shown on account pages when this build has no accounts (local mode). */
export function LocalModeNotice() {
  return (
    <AuthShell title="Accounts are off here">
      <Callout tone="info">
        This copy of {BRAND.name} runs without accounts (no Firebase configuration), so the reviewer
        is open to anyone who can reach it.
      </Callout>
      <Link to="/app" className={buttonClassName('primary', 'lg', styles.full)}>
        Open the reviewer
      </Link>
    </AuthShell>
  );
}

export function AuthErrorPage({ message }: { message: string }) {
  return (
    <AuthShell title="Sign-in is unavailable">
      <Callout tone="danger" role="alert">
        {message}
      </Callout>
      <Button
        variant="secondary"
        size="lg"
        className={styles.full}
        onClick={() => {
          window.location.reload();
        }}
      >
        Reload
      </Button>
    </AuthShell>
  );
}

function PasswordField({
  value,
  onChange,
  autoComplete,
  label = 'Password',
  hint,
}: {
  value: string;
  onChange: (value: string) => void;
  autoComplete: 'current-password' | 'new-password';
  label?: string;
  hint?: string;
}) {
  const [visible, setVisible] = useState(false);
  const id = useId();
  const hintId = useId();
  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      <div className={styles.passwordRow}>
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
          }}
          autoComplete={autoComplete}
          required
          minLength={autoComplete === 'new-password' ? MIN_PASSWORD_LENGTH : undefined}
          aria-describedby={hint ? hintId : undefined}
        />
        <button
          type="button"
          className={styles.reveal}
          onClick={() => {
            setVisible((current) => !current);
          }}
          aria-label={visible ? 'Hide password' : 'Show password'}
          aria-pressed={visible}
        >
          {visible ? <EyeOff size={15} aria-hidden /> : <Eye size={15} aria-hidden />}
        </button>
      </div>
      {hint && (
        <span id={hintId} className={styles.hint}>
          {hint}
        </span>
      )}
    </div>
  );
}

function EmailField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <div className={styles.field}>
      <label htmlFor={id}>Email</label>
      <input
        id={id}
        type="email"
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        autoComplete="email"
        inputMode="email"
        required
      />
    </div>
  );
}

function Divider() {
  return (
    <div className={styles.divider} role="presentation">
      <span>or</span>
    </div>
  );
}

/** Log in and sign up share one form; only the wording and the call differ. */
function CredentialsPage({ mode }: { mode: 'login' | 'signup' }) {
  const { service } = useAuth();
  const { search } = useLocation();
  const next = safeNextPath(search.get('next'));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<'email' | 'google' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const signup = mode === 'signup';

  const run = async (kind: 'email' | 'google', action: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await action();
      // The session listener moves signed-in users on (to the app or to email verification).
    } catch (caught) {
      if (!isCancelled(caught)) setError(authErrorMessage(caught));
      setBusy(null);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!service) return;
    if (signup && password.length < MIN_PASSWORD_LENGTH) {
      setError(`Choose a password with at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    void run('email', () =>
      signup ? service.signUp(email.trim(), password) : service.signIn(email.trim(), password),
    );
  };

  const withNext = (path: string) =>
    next === '/app' ? path : `${path}?next=${encodeURIComponent(next)}`;

  return (
    <AuthShell
      title={signup ? 'Create your account' : 'Log in to DiffGuard'}
      intro={
        signup
          ? 'Free and open source. You will add your own AI provider key after signing up.'
          : 'Welcome back. Log in to open the reviewer.'
      }
      footer={
        signup ? (
          <>
            Already have an account? <Link to={withNext('/login')}>Log in</Link>
          </>
        ) : (
          <>
            New to {BRAND.name}? <Link to={withNext('/signup')}>Create an account</Link>
          </>
        )
      }
    >
      {error && (
        <Callout tone="danger" role="alert">
          {error}
        </Callout>
      )}
      <Button
        variant="secondary"
        size="lg"
        className={styles.full}
        disabled={busy !== null}
        onClick={() => {
          if (service) void run('google', () => service.signInWithGoogle());
        }}
        icon={
          busy === 'google' ? (
            <LoaderCircle size={16} className={styles.spin} aria-hidden />
          ) : undefined
        }
      >
        Continue with Google
      </Button>
      <Divider />
      <form className={styles.form} onSubmit={submit} noValidate={false}>
        <EmailField value={email} onChange={setEmail} />
        <PasswordField
          value={password}
          onChange={setPassword}
          autoComplete={signup ? 'new-password' : 'current-password'}
          {...(signup ? { hint: `At least ${MIN_PASSWORD_LENGTH} characters.` } : {})}
        />
        {!signup && (
          <Link to="/reset-password" className={styles.forgot}>
            Forgot password?
          </Link>
        )}
        <Button
          type="submit"
          variant="primary"
          size="lg"
          className={styles.full}
          disabled={busy !== null}
          icon={
            busy === 'email' ? (
              <LoaderCircle size={16} className={styles.spin} aria-hidden />
            ) : undefined
          }
        >
          {signup ? 'Create account' : 'Log in'}
        </Button>
      </form>
      {signup && (
        <p className={styles.small}>
          We will email you a link to confirm your address. Your account holds only your email and
          sign-in method; see <a href={BRAND.privacyPath}>privacy</a>.
        </p>
      )}
    </AuthShell>
  );
}

export function LoginPage() {
  return <CredentialsPage mode="login" />;
}

export function SignupPage() {
  return <CredentialsPage mode="signup" />;
}

export function ResetPasswordPage() {
  const { service } = useAuth();
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!service) return;
    setState('sending');
    setError(null);
    try {
      await service.sendPasswordReset(email.trim());
      setState('sent');
    } catch (caught) {
      // Never reveal whether an address has an account; only show input and network problems.
      if (codeOf(caught) === 'auth/user-not-found') setState('sent');
      else {
        setError(authErrorMessage(caught));
        setState('idle');
      }
    }
  };

  return (
    <AuthShell
      title="Reset your password"
      intro="Enter your account's email and we will send you a link to choose a new password."
      footer={
        <Link to="/login" className={styles.back}>
          <ArrowLeft size={14} aria-hidden /> Back to log in
        </Link>
      }
    >
      {state === 'sent' ? (
        <Callout tone="success" role="status" title="Check your email">
          If an account exists for {email.trim()}, a reset link is on its way. It can take a minute;
          check your spam folder too.
        </Callout>
      ) : (
        <form className={styles.form} onSubmit={(event) => void submit(event)}>
          {error && (
            <Callout tone="danger" role="alert">
              {error}
            </Callout>
          )}
          <EmailField value={email} onChange={setEmail} />
          <Button
            type="submit"
            variant="primary"
            size="lg"
            className={styles.full}
            disabled={state === 'sending'}
          >
            {state === 'sending' ? 'Sending…' : 'Send reset link'}
          </Button>
        </form>
      )}
    </AuthShell>
  );
}

const RESEND_COOLDOWN_S = 60;

export function VerifyEmailPage({ email, next }: { email: string | null; next: string }) {
  const { service, setUser } = useAuth();
  const [busy, setBusy] = useState<'check' | 'resend' | null>(null);
  const [message, setMessage] = useState<{
    tone: 'danger' | 'info' | 'success';
    text: string;
  } | null>(null);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => {
      setCooldown((value) => value - 1);
    }, 1000);
    return () => {
      clearTimeout(timer);
    };
  }, [cooldown]);

  const check = async () => {
    if (!service) return;
    setBusy('check');
    setMessage(null);
    try {
      const user = await service.refreshUser();
      if (user?.emailVerified) {
        setUser(user);
        navigate(next, { replace: true });
        return;
      }
      setMessage({
        tone: 'info',
        text: 'Your email is not verified yet. Open the link in the email, then try again.',
      });
    } catch (caught) {
      setMessage({ tone: 'danger', text: authErrorMessage(caught) });
    }
    setBusy(null);
  };

  const resend = async () => {
    if (!service) return;
    setBusy('resend');
    setMessage(null);
    try {
      await service.sendEmailVerification();
      setMessage({ tone: 'success', text: 'A new verification email is on its way.' });
      setCooldown(RESEND_COOLDOWN_S);
    } catch (caught) {
      setMessage({ tone: 'danger', text: authErrorMessage(caught) });
    }
    setBusy(null);
  };

  return (
    <AuthShell
      title="Verify your email"
      footer={
        <button
          type="button"
          className={styles.linkButton}
          onClick={() => {
            navigate('/', { replace: true });
            void service?.signOut();
          }}
        >
          Log out and use a different account
        </button>
      }
    >
      <div className={styles.verifyIcon}>
        <MailCheck size={22} aria-hidden />
      </div>
      <p className={styles.intro}>
        We sent a verification link to <strong>{email ?? 'your email address'}</strong>. Open it to
        confirm the address, then continue here.
      </p>
      {message && (
        <Callout tone={message.tone} role={message.tone === 'danger' ? 'alert' : 'status'}>
          {message.text}
        </Callout>
      )}
      <Button
        variant="primary"
        size="lg"
        className={styles.full}
        disabled={busy !== null}
        onClick={() => void check()}
      >
        {busy === 'check' ? 'Checking…' : 'I have verified my email'}
      </Button>
      <Button
        variant="secondary"
        size="lg"
        className={styles.full}
        disabled={busy !== null || cooldown > 0}
        onClick={() => void resend()}
      >
        {cooldown > 0 ? `Resend email (${cooldown} s)` : 'Resend email'}
      </Button>
    </AuthShell>
  );
}
