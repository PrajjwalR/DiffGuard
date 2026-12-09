# Release readiness

Assessment of 2026-12-09, after Phase 10 (public release with Bring Your Own Key). Owner
decision: the first release is **public**, and every user brings their own AI key.

## Summary

| Level                         | Verdict                                  | Remaining                                                                           |
| ----------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------- |
| Personal / local use          | **Ready**                                | —                                                                                   |
| Small team (shared instance)  | **Ready once deployed** (same as public) | A host, a domain, HTTPS                                                             |
| Public release for developers | **Built and tested; not yet deployed**   | Owner: host, domain, deploy, smoke test, one real-key review, manual browser checks |

Nothing has been deployed. "Ready" below means implemented and verified by automated tests
locally, including a production-mode instance in three browser engines.

## What a public BYOK release needs, and its status

| Area                    | Decision                                                                                                                               | Status                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| AI cost                 | Users bring their own key and pay their provider; the server holds no key and refuses to start with one (ADR-057)                      | ✅ Built, tested                                                                        |
| Key handling            | Tab memory only; sent only with AI requests, in headers; used for one request; never stored, logged, or returned                       | ✅ Tested: responses, errors, logs, other users' requests, storage, cookies, URLs, page |
| Authentication          | **Not needed for launch.** Nobody can spend our AI budget; accounts would add stored personal data for no extra protection (ADR-058)   | ✅ Decision documented                                                                  |
| Abuse prevention        | Per-IP limits (AI requests stricter), a cap on AI calls in flight, body caps, timeouts, `Retry-After`                                  | ✅ Built, tested; per instance                                                          |
| Hosting                 | One container: the API serves the web app (one origin, no CORS); TLS at the host or a proxy (ADR-058)                                  | ✅ Dockerfile; runtime stage reproduced and smoke-tested natively; image build not run  |
| API exposure            | Host allowlist (`ALLOWED_HOSTS`, ADR-056), health exempt for platform probes; `TRUST_PROXY` only behind a proxy                        | ✅ Tested                                                                               |
| Browser security        | Strict CSP (no `unsafe-eval`; one inline script, by hash), `frame-ancestors 'none'`, nosniff, no-referrer, COOP/CORP, HSTS, `no-store` | ✅ Zero violations in three engines (scan, Git, highlighting, GitHub, key dialog)       |
| Provider errors         | One automatic retry (ADR-019); user-key errors are `401` "your API key" and offer the settings                                         | ✅ Tested                                                                               |
| Logging and monitoring  | Metadata-only JSON logs (method, path, host, client IP, status, time); never code or keys; health endpoint                             | ✅ Tested; alerting is the operator's (`docs/DEPLOYMENT.md`)                            |
| Privacy                 | In-app page `/privacy.html`; nothing stored server-side; IP logging and provider terms disclosed                                       | ✅ Written from the implementation; operator adds log retention and contact             |
| Data isolation          | No accounts or stored user data; each request carries its own key; nothing shared between requests                                     | ✅ Tested (no key carried over between requests)                                        |
| Deployment and rollback | Stateless: deploy and roll back by image tag; smoke-test script                                                                        | ✅ Documented; not exercised on a real host                                             |
| Accessibility           | WCAG 2.1 AA audits on every screen, the key dialog, and the privacy page; keyboard flows                                               | ✅ Automated; manual screen-reader pass pending                                         |
| Dependencies            | `pnpm audit` clean (ADR-055)                                                                                                           | ✅                                                                                      |

## Owner actions before launch

1. **Choose a host and a domain** (any container host). Set `ALLOWED_HOSTS`, `TRUST_PROXY=true`,
   and HTTPS. Follow `docs/DEPLOYMENT.md`.
2. **Run** `node scripts/smoke-test.mjs https://<your domain>`; all checks must pass.
3. **Review one small change with your own key** on the deployed site (the only step that uses
   a real key; the automated tests use a local fake provider).
4. **Add log retention and a contact** to the privacy page.
5. **Manual browser checks** (`docs/BROWSER_TESTING.md`): folder dialogs and Finder drag and
   drop in Firefox and Safari, and a short VoiceOver or NVDA pass.

## Known limitations at launch

- Review quality is measured on a small synthetic set with one free model; 1 harder case, 19
  general re-run cases, and live false-positive investigations are unmeasured
  (`docs/EVALUATION.md`).
- Limits are per instance (in memory); several instances need limits at the proxy. Users behind
  one network address share its rate limit.
- Keys pass through the server in memory (required by the server-side review engine); users
  trust the server while a request runs, which the privacy page states.
- Secret detection recognizes common formats only.

## Optional, after launch (no evidence of need yet)

- Alias-aware import scanning; windowed rendering of very large unchanged regions.
- More providers, only if users ask.
- Accounts, teams, or billing: not planned (Bring Your Own Key makes them unnecessary).
