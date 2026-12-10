import { lazy, Suspense } from 'react';
import { AUTHED_PATHS } from './authed-paths';
import { AuthLoading } from './pages/AuthLoading';
import { Landing } from './pages/Landing';
import { NotFound } from './pages/NotFound';
import { useLocation } from './router';

/** Account pages, Firebase, and the reviewer load only when needed: the landing page stays light. */
const AuthedRoutes = lazy(() => import('./AuthedRoutes'));

export function Root() {
  const { pathname } = useLocation();
  if (pathname === '/') return <Landing />;
  if (AUTHED_PATHS.includes(pathname)) {
    return (
      <Suspense fallback={<AuthLoading />}>
        <AuthedRoutes />
      </Suspense>
    );
  }
  return <NotFound />;
}
