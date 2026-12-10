/**
 * Client-side pages of the web app besides `/` (ADR-059). Hosts serve
 * `index.html` for these paths so a reload or a shared link works.
 */
export const WEB_APP_PATHS = [
  '/app',
  '/login',
  '/signup',
  '/reset-password',
  '/verify-email',
] as const;
