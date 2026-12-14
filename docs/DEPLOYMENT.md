# Deployment

How to deploy DiffGuard publicly on **Vercel** with **Firebase Authentication** and Bring Your
Own Key (ADR-057, ADR-059 to ADR-062). Nothing here has been deployed yet: creating the
Firebase and Vercel projects and setting their variables are the owner's steps. Everything in
the repository is built and tested locally: the Vercel output with `scripts/vercel-preview.mjs`
and accounts against the Firebase Auth Emulator (`pnpm e2e:auth`).

No paid service is required: Vercel Hobby and Firebase's free Spark plan cover it. The
optional shared rate-limit store (Upstash Redis) has a free tier but needs its own account.

## Architecture

```
Browser ──HTTPS──▶ Vercel ─┬─ static files        the web app: / landing, /app reviewer, sign-in pages
                           └─ /api/* ──▶ one Node.js function (Fastify, stateless)
                                          ├─ verifies the Firebase ID token (Google's public keys)
                                          └──HTTPS──▶ the user's chosen AI provider (one of ten), with the user's own key
Browser ──HTTPS──▶ Firebase Authentication   (sign-up, sign-in, tokens; Firebase client SDK)
Browser ──HTTPS──▶ api.github.com            (pull requests, read-only, optional token; never via us)
```

- **One origin:** the web app and `/api` share the `*.vercel.app` domain, so there is no CORS
  configuration; other sites' pages cannot read API responses, and every API call needs a
  token anyway.
- **Accounts:** Firebase Authentication with the client SDK only. The API needs no service
  account or Admin credentials: it checks ID tokens against Google's public keys using the
  project ID, which is public.
- **Stateless:** no database. Accounts live in Firebase; nothing about a user is stored by
  DiffGuard (rate-limit counters aside, ADR-061).
- **No server AI key:** users bring their own; the function refuses to start with a server key.

## How the Vercel build works (ADR-062)

`vercel.json` runs `pnpm install --frozen-lockfile`, then
`pnpm build && node scripts/vercel-build.mjs`. The script writes `.vercel/output` with the Build
Output API, which Vercel deploys as is:

| Output                | What                                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------- |
| `static/`             | The web app (`apps/web/dist`) and the privacy page                                                    |
| `functions/api.func/` | The API bundled into one ES module (`apps/api/src/vercel.ts`), Node.js 24, `maxDuration` 300 s        |
| `config.json`         | Routes: `/api/*` to the function; `/app`, `/login`, … to the app; 404 page; security headers; caching |

The CSP is computed at build time from the built page (inline script hash) and the Firebase
auth domain. The build stops if the Firebase variables are missing, or if the web build and the
API name different Firebase projects.

Check it locally before deploying:

```sh
export VITE_FIREBASE_API_KEY=… VITE_FIREBASE_AUTH_DOMAIN=… VITE_FIREBASE_PROJECT_ID=… VITE_FIREBASE_APP_ID=…
pnpm build && node scripts/vercel-build.mjs
VERCEL=1 node scripts/vercel-preview.mjs 3297 &          # serves .vercel/output as Vercel routes it
node scripts/smoke-test.mjs http://127.0.0.1:3297 --local
```

CI does the same with a demo project on every push and pull request.

## 1. Firebase (owner, manual)

1. **Create a project** at <https://console.firebase.google.com> (Spark plan; no billing). Google
   Analytics is not needed.
2. **Authentication → Get started → Sign-in method:**
   - enable **Email/Password** (leave "Email link" off);
   - enable **Google** and choose the support email.
3. **Authentication → Settings:**
   - **Authorized domains:** add your production domain, for example `diffguard.vercel.app`
     (`localhost` is there already). Google sign-in and the links in emails work only on
     authorized domains; Vercel preview URLs are not covered unless you add them one by one.
   - **User actions → Email enumeration protection:** keep it on (the default for new projects).
   - Optional: **Password policy**, require at least 8 characters (the sign-up form already asks
     for 8).
4. **Project settings → General → Your apps → Add app → Web** (no Firebase Hosting). Copy
   `apiKey`, `authDomain`, `projectId`, and `appId` into the Vercel variables below. These
   identify the project and are public by design; they are not secrets.
5. Recommended: in the Google Cloud console, **APIs & Services → Credentials**, restrict that
   browser key to HTTP referrers `https://<your-domain>/*` and `http://localhost:5173/*`, and to
   the Identity Toolkit API and Token Service API.
6. Optional: **Authentication → Templates** to word the verification and reset emails. The links
   use Firebase's own action page on `<project>.firebaseapp.com`.

Never create or download a service-account key for DiffGuard: nothing needs one.

## 2. Vercel (owner, manual)

1. **Import** the GitHub repository into a Vercel project on the Hobby plan. Leave the root
   directory as the repository root and the framework preset as **Other**; `vercel.json`
   supplies the commands.
2. **Settings → Build and Deployment → Node.js Version:** `24.x`.
3. **Settings → Environment Variables** (Production, and Preview if you use previews):

   | Variable                           | Value                                   | Notes                                                             |
   | ---------------------------------- | --------------------------------------- | ----------------------------------------------------------------- |
   | `VITE_FIREBASE_API_KEY`            | from step 1.4                           | Build time; public                                                |
   | `VITE_FIREBASE_AUTH_DOMAIN`        | `<project>.firebaseapp.com`             | Build time; also added to the CSP                                 |
   | `VITE_FIREBASE_PROJECT_ID`         | `<project>`                             | Build time and runtime: the API verifies tokens for this project  |
   | `VITE_FIREBASE_APP_ID`             | from step 1.4                           | Build time; public                                                |
   | `ENABLE_EXPERIMENTAL_COREPACK`     | `1`                                     | Vercel then uses the pnpm version pinned in `package.json`        |
   | `AI_PROVIDER`                      | `gemini` or `anthropic` (optional)      | Only the provider suggested first in the key dialog               |
   | `AI_REVIEW_MODEL`                  | e.g. `gemini-3.5-flash-lite` (optional) | Suggested model, preselected when the user's key can use it       |
   | `RATE_LIMIT_AI_PER_MINUTE`         | `20` (default)                          | AI requests per user per minute                                   |
   | `RATE_LIMIT_AI_PER_DAY`            | `200` (default)                         | AI requests per user per UTC day                                  |
   | `RATE_LIMIT_PER_MINUTE`            | `300` (default)                         | All requests per IP per minute, per instance                      |
   | `UPSTASH_REDIS_REST_URL`, `_TOKEN` | optional                                | Shared AI limits across instances (ADR-061); a secret: mark it so |
   | `LOG_LEVEL`                        | `info` (default) or `warn`              | Function logs never contain code, keys, or tokens                 |

   Must stay **unset**: `GEMINI_API_KEY`, `ANTHROPIC_API_KEY` (the function refuses to start),
   `FIREBASE_AUTH_EMULATOR_HOST` and every `*_BASE_URL` provider override (refused on Vercel),
   `AI_KEY_SOURCE` (defaults to `user`). Supporting ten providers (ADR-063) needs no new
   variables: users bring their own keys for each.
   `FIREBASE_PROJECT_ID` is optional and must equal `VITE_FIREBASE_PROJECT_ID` if set.
   `ALLOWED_HOSTS`, `TRUST_PROXY`, `HOST`, `PORT`, and `WEB_DIST_DIR` do not apply on Vercel.

4. **Deploy.** Then add the production domain to Firebase's authorized domains (step 1.3) if you
   have not yet.
5. **Smoke test** (no sign-in, no AI call):

   ```sh
   node scripts/smoke-test.mjs https://<your-domain>
   ```

6. **Manual check (owner, once):** sign up with email and password, open the verification
   link, sign in with Google, add your own AI key and review a small change, then delete the
   test accounts from the account menu. Watch the browser console for Content Security Policy
   reports during Google sign-in; the policy allows `apis.google.com` (scripts) and the auth
   domain (frame), which is what the Firebase SDK needs, but this has only been verified
   against the emulator.

## Limits on Vercel

- **Duration:** the function may run 300 s (Hobby's maximum with Fluid compute). A review's AI
  budget (`AI_REVIEW_TIMEOUT_MS`, default 180 s) must stay at or under 270 s; the configuration
  refuses more.
- **Request size:** Vercel accepts request bodies up to 4.5 MB. The API's own caps are lower
  (compare 4 MB, review and investigate 2 MB, and the character limits inside), so a
  too-large input gets the API's clear `413`/`400` error.
- **Rate limits (ADR-061):** the per-IP flood guard and the concurrent-AI cap are per instance.
  AI requests are counted per user per minute and per day; in memory these counts are per
  instance too, which Vercel's instance reuse makes useful but not exact. Set the Upstash
  variables to make them exact across instances; if Upstash fails, counting falls back to
  memory and a warning is logged.
- **Sessions:** Firebase ID tokens live one hour and the SDK refreshes them. A deleted or
  disabled account's existing token stays valid until it expires (the API does not call
  Firebase to check revocation: that would need Admin credentials).
- **Preview deployments** are protected by Vercel Authentication by default; Google sign-in and
  email links on a preview URL need that URL in Firebase's authorized domains.

## Operate

- **Health:** `GET /api/health` (`keySource: user`, `configured: false`) is public.
- **Logs:** Vercel's function logs get one JSON line per request at `info` (method, path, client
  IP, status, duration) plus counts and durations for reviews; never code, findings, model
  output, keys, or tokens (tested). Retention follows your Vercel plan; state it in the privacy
  page if you change it.
- **Monitoring:** watch `5xx` rates, `401 INVALID_TOKEN` spikes (a misconfigured project ID), and
  `429` / `503 SERVER_BUSY` (abuse or limits set too low).
- **Rollback:** Vercel keeps every deployment; promote the previous one (Instant Rollback). The
  app is stateless, so there is nothing to migrate.
- **Updates:** `pnpm check`, `pnpm e2e`, and `pnpm e2e:auth` before deploying; `pnpm audit`
  regularly.

## Security checklist before going live

- [ ] Firebase: Email/Password and Google enabled; production domain authorized; email
      enumeration protection on; no service-account key created.
- [ ] Vercel: the four `VITE_FIREBASE_*` variables set; no `GEMINI_API_KEY`,
      `ANTHROPIC_API_KEY`, `FIREBASE_AUTH_EMULATOR_HOST`, or any `*_BASE_URL` provider override
      (the function refuses to start with one).
- [ ] `node scripts/smoke-test.mjs https://<your-domain>`: all checks pass.
- [ ] Manual check (step 2.6) done, test accounts deleted.
- [ ] Privacy page reviewed for your setup (log retention, Upstash if used).

## Self-hosting without Vercel (optional)

The API can still serve the web app itself (`WEB_DIST_DIR`), on any Node 24+ host behind a TLS
proxy; Docker is not required. Accounts work the same way: build the web app with the
`VITE_FIREBASE_*` variables and start the API with `FIREBASE_PROJECT_ID` and
`FIREBASE_AUTH_DOMAIN` (for the CSP):

```sh
pnpm install --frozen-lockfile
VITE_FIREBASE_API_KEY=… VITE_FIREBASE_AUTH_DOMAIN=… VITE_FIREBASE_PROJECT_ID=… VITE_FIREBASE_APP_ID=… pnpm build
AI_KEY_SOURCE=user WEB_DIST_DIR=apps/web/dist ALLOWED_HOSTS=reviewer.example.com TRUST_PROXY=true \
  FIREBASE_PROJECT_ID=<project> FIREBASE_AUTH_DOMAIN=<project>.firebaseapp.com \
  HOST=0.0.0.0 PORT=8080 node apps/api/dist/server.js
```

Without `FIREBASE_PROJECT_ID` the server has no accounts and answers anyone who can reach it:
use that only on your own machine. The `Dockerfile` builds that no-accounts variant; it is kept
for reference and is not part of the Vercel deployment.
