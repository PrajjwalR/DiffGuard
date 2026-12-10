import { lazy, Suspense, useEffect } from 'react';
import type { ReactNode } from 'react';
import { AuthProvider, useAuth } from './auth/AuthProvider';
import type { AuthService } from './auth/types';
import { AccountMenu } from './components/account/AccountMenu';
import { AuthLoading } from './pages/AuthLoading';
import {
  AuthErrorPage,
  LocalModeNotice,
  LoginPage,
  ResetPasswordPage,
  SignupPage,
  VerifyEmailPage,
} from './pages/AuthPages';
import { navigate, safeNextPath, useLocation } from './router';

/** The reviewer is the largest chunk; account pages do not need it. */
const App = lazy(() => import('./App').then((module) => ({ default: module.App })));

function Redirect({ to }: { to: string }) {
  useEffect(() => {
    navigate(to, { replace: true });
  }, [to]);
  return null;
}

/**
 * Account pages and the protected reviewer (ADR-059). The browser-side guard
 * is for navigation only; the API enforces sign-in on every request (ADR-060).
 */
function Routes() {
  const { state } = useAuth();
  const { pathname, search } = useLocation();
  const next = safeNextPath(search.get('next'));

  if (state.status === 'loading') return <AuthLoading />;
  if (state.status === 'error') return <AuthErrorPage message={state.message} />;

  if (pathname === '/app') {
    const reviewer = (account?: ReactNode) => (
      <Suspense fallback={<AuthLoading label="Loading the reviewer…" />}>
        <App account={account} />
      </Suspense>
    );
    if (state.status === 'local') return reviewer();
    if (state.status === 'signed-out') return <Redirect to="/login?next=%2Fapp" />;
    if (!state.user.emailVerified) return <Redirect to="/verify-email" />;
    return reviewer(<AccountMenu user={state.user} />);
  }

  if (state.status === 'local') return <LocalModeNotice />;

  if (pathname === '/verify-email') {
    if (state.status === 'signed-out') return <Redirect to="/login" />;
    if (state.user.emailVerified) return <Redirect to={next} />;
    return <VerifyEmailPage email={state.user.email} next={next} />;
  }

  // Login, sign-up, and reset are for signed-out visitors; signed-in users move on.
  if (state.status === 'signed-in') {
    return <Redirect to={state.user.emailVerified ? next : `/verify-email${nextQuery(next)}`} />;
  }
  if (pathname === '/signup') return <SignupPage />;
  if (pathname === '/reset-password') return <ResetPasswordPage />;
  return <LoginPage />;
}

const nextQuery = (next: string) => (next === '/app' ? '' : `?next=${encodeURIComponent(next)}`);

export default function AuthedRoutes({
  loadService,
}: {
  /** Tests pass a fake auth service. */
  loadService?: () => Promise<AuthService | null>;
}) {
  return (
    <AuthProvider {...(loadService ? { load: loadService } : {})}>
      <Routes />
    </AuthProvider>
  );
}
