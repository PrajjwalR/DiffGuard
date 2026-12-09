# Release readiness

Assessment of 2026-12-08 (after Stage 8.12). Nothing in the "public release" part is
implemented: authentication, hosting, deployment, and paid services need the owner's
authorization first.

## 1. Single-machine release (intended use): ready

| Requirement        | Status                                                                                                                                              |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functionality      | Compare, review (single/multi-file, general/security), investigation, related files, folder mode, local Git, GitHub PRs                             |
| Tests              | 685 unit/integration, 60 end-to-end in Chromium, Firefox, WebKit, performance suite                                                                 |
| API key protection | Server-side only, never logged or returned; browser never sees it                                                                                   |
| Network exposure   | API binds to `127.0.0.1`                                                                                                                            |
| Privacy            | Nothing sent without a click; secret check on every file sent (ADR-038, ADR-054); folder and Git read only in the browser; only the theme is stored |
| Accessibility      | WCAG 2.1 AA audits on every main screen and state, both themes, keyboard flows                                                                      |
| Dependencies       | `pnpm audit`: no known vulnerabilities (ADR-055)                                                                                                    |
| Build              | `pnpm check` (lint, type-check, tests, format, production build) passes                                                                             |

**Before calling it 1.0:** the 5 harder evaluation cases (not yet measured, like the 19 general cases
and the Phase 8.5 investigations, `docs/EVALUATION.md`); the owner's manual
browser and screen-reader checks (`docs/BROWSER_TESTING.md`).

## 2. Public or shared release: not ready (deployment blockers)

| Area                | What is needed                                                                                                                                                          | Notes                                                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Authentication      | Identify who may spend AI quota. Simplest fit: a single shared access token or reverse-proxy auth for a small team; accounts only if needed                             | The owner ruled out mandatory GitHub OAuth and unnecessary accounts                 |
| Rate limiting       | Per-user and global limits on `/api/review` and `/api/investigate` (requests per minute, provider calls per day), returning `429` with `retryable`                      | The existing 2-call bound per request (ADR-019) caps cost per request, not per user |
| Abuse prevention    | The limits above, body caps (in place), timeouts (in place), and a daily spend ceiling at the provider                                                                  | Reviews accept arbitrary code; it is never executed (in place)                      |
| Hosting             | Same-origin reverse proxy (static web + `/api`) recommended: no CORS, cookies or headers simple                                                                         | Open question in `DECISIONS.md`                                                     |
| API-key protection  | Key from a secret store or environment of the host, never in the image or repository                                                                                    | Already server-side; `.env` is git-ignored                                          |
| Transport           | HTTPS only; security headers (CSP, `frame-ancestors`, `referrer-policy`) at the proxy                                                                                   | The web app loads no third-party scripts or fonts                                   |
| Operational logging | Structured metadata logs (in place, never code), request IDs, error rates, provider failures and retries, retention policy                                              | Logs already exclude code, paths, and model output                                  |
| Data privacy        | Privacy notice: code goes to the configured AI provider; Gemini's free tier may use inputs to improve Google's products (use a paid tier or Anthropic for private code) | Paid providers need the owner's approval                                            |
| Deployment config   | Container or service definition, environment validation (in place via `config.ts`), health check (`/api/health`, in place)                                              | None exists                                                                         |
| Build and release   | CI running `pnpm check`, `pnpm e2e`, `pnpm audit`; versioned releases; changelog                                                                                        | Git remote and CI are the owner's                                                   |

## 3. Recommended order, if the owner decides to share it

1. Hosting decision (same-origin proxy) and HTTPS.
2. Authentication (smallest scheme that fits the audience) and rate limiting, together.
3. CI with the existing gates; deployment definition; provider spend ceiling.
4. Privacy notice and provider choice for private code.
