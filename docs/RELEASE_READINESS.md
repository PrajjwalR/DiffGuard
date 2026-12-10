# Release readiness

Assessment of 2026-12-09, after Phase 10 (public release with Bring Your Own Key), updated
2026-12-10 after Phase 11 (landing page, Firebase accounts, Vercel). Owner decisions: the first
release is **public** on Vercel (`vercel.app` domain), users sign in with Firebase
Authentication, and every user brings their own AI key.

## Summary

| Level                         | Verdict                                  | Remaining                                                                           |
| ----------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------- |
| Personal / local use          | **Ready**                                | —                                                                                   |
| Small team (shared instance)  | **Ready once deployed** (same as public) | Firebase and Vercel projects                                                        |
| Public release for developers | **Built and tested; not yet deployed**   | Owner: Firebase and Vercel setup, deploy, smoke test, manual sign-in and key checks |

Nothing has been deployed. "Ready" below means implemented and verified by automated tests
locally, including a production-mode instance in three browser engines.

## What a public BYOK release needs, and its status

| Area                    | Decision                                                                                                                               | Status                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| AI cost                 | Users bring their own key and pay their provider; the server holds no key and refuses to start with one (ADR-057)                      | ✅ Built, tested                                                                        |
| Key handling            | Tab memory only; sent only with AI requests, in headers; used for one request; never stored, logged, or returned                       | ✅ Tested: responses, errors, logs, other users' requests, storage, cookies, URLs, page |
| Authentication          | Firebase Authentication (email + verification, Google); every API route but health verifies the ID token (ADR-059, ADR-060)            | ✅ Tested with signed test tokens and the Firebase Auth Emulator; real project pending  |
| Abuse prevention        | Per-IP flood guard, AI requests per user per minute and per day, a cap on AI calls in flight, body caps, `Retry-After` (ADR-061)       | ✅ Built, tested; exact across instances only with the optional Upstash store           |
| Hosting                 | Vercel Build Output API: static app + one Node.js 24 function, one origin, no CORS (ADR-062)                                           | ✅ Output built, served locally, smoke-tested, and checked in CI; not deployed          |
| API exposure            | Host allowlist (`ALLOWED_HOSTS`, ADR-056), health exempt for platform probes; `TRUST_PROXY` only behind a proxy                        | ✅ Tested                                                                               |
| Browser security        | Strict CSP (no `unsafe-eval`; one inline script, by hash), `frame-ancestors 'none'`, nosniff, no-referrer, COOP/CORP, HSTS, `no-store` | ✅ Zero violations in three engines (scan, Git, highlighting, GitHub, key dialog)       |
| Provider errors         | One automatic retry (ADR-019); user-key errors are `401` "your API key" and offer the settings                                         | ✅ Tested                                                                               |
| Logging and monitoring  | Metadata-only JSON logs (method, path, host, client IP, status, time); never code or keys; health endpoint                             | ✅ Tested; alerting is the operator's (`docs/DEPLOYMENT.md`)                            |
| Privacy                 | In-app page `/privacy.html`; nothing stored server-side; IP logging and provider terms disclosed                                       | ✅ Written from the implementation; operator adds log retention and contact             |
| Data isolation          | No stored user data; the user ID comes only from the verified token; each request carries its own key                                  | ✅ Tested (no key carried over; browser-supplied IDs ignored)                           |
| Deployment and rollback | Stateless: Vercel deployments and Instant Rollback; smoke-test script                                                                  | ✅ Documented; not exercised on a real host                                             |
| Accessibility           | WCAG 2.1 AA audits on every screen, the key dialog, and the privacy page; keyboard flows                                               | ✅ Automated; manual screen-reader pass pending                                         |
| Dependencies            | `pnpm audit` clean (ADR-055)                                                                                                           | ✅                                                                                      |

## Owner actions before launch

1. **Set up Firebase and Vercel** as in `docs/DEPLOYMENT.md` (sign-in methods, authorized
   domain, web app config, Vercel variables) and deploy.
2. **Run** `node scripts/smoke-test.mjs https://<your domain>`; all checks must pass.
3. **Sign up, verify, sign in with Google, and review one small change with your own key** on
   the deployed site (the only step that uses a real key or real Firebase project), then
   delete the test accounts.
4. **Add log retention and a contact** to the privacy page.
5. **Manual browser checks** (`docs/BROWSER_TESTING.md`): folder dialogs and Finder drag and
   drop in Firefox and Safari, and a short VoiceOver or NVDA pass.

## Known limitations at launch

- Review quality is measured on a small synthetic set with one free model; 1 harder case, 19
  general re-run cases, and live false-positive investigations are unmeasured
  (`docs/EVALUATION.md`).
- Without the optional Upstash store, limits are per Vercel instance. Users behind one network
  address share the per-IP flood guard.
- A deleted or disabled account's sign-in token stays valid for up to an hour (no revocation
  check without Admin credentials).
- Keys pass through the server in memory (required by the server-side review engine); users
  trust the server while a request runs, which the privacy page states.
- Secret detection recognizes common formats only.

## Optional, after launch (no evidence of need yet)

- Alias-aware import scanning; windowed rendering of very large unchanged regions.
- More providers, only if users ask.
- Teams or billing: not planned (Bring Your Own Key makes them unnecessary).
