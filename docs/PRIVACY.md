# Privacy

The user-facing privacy and security page is `apps/web/public/privacy.html`, served at
`/privacy.html` and linked from the review panel and the AI provider settings. It is the single
source of truth; keep it in step with the implementation:

- what is sent where (comparing, reviewing, investigating, GitHub loading),
- the API key lifecycle (tab memory only, at most one key per provider for the ten supported
  providers, only the active key sent and only with AI requests, never stored or logged),
- accounts (Firebase Authentication: what Firebase keeps, the sign-in session in the browser,
  what the server learns from a token, account deletion),
- what is kept (no user data on our server; request logs with client IPs; rate-limit counters
  under a hashed account ID; the theme and session in the browser; the provider's own terms),
- the protections and the limitations.

Claims on that page are covered by tests: `apps/api/src/byok.test.ts` (keys never in responses,
errors, logs, or other requests, for all ten providers), `apps/api/src/vercel.test.ts` (no
provider endpoint overrides on Vercel), `apps/web/src/byok/key-store.test.ts` (memory only), `apps/web/src/App.byok.test.tsx` (never in storage, cookies,
URLs, or the page), `apps/api/src/hosting.test.ts` (no-store, headers),
`apps/api/src/auth.test.ts` (tokens verified, never logged; the user ID only from the token),
`apps/web/src/auth.test.tsx` (log out and deletion forget the AI key),
`apps/api/src/rate-limit-store.test.ts` (hashed IDs), `e2e/production.spec.ts` (the deployed
setup in three engines), and `e2e/auth/accounts.spec.ts` (accounts end to end). When the implementation
changes what is sent or kept, update the page in the same change.

Operators must add their log retention period and contact details before going live, and
mention the shared rate-limit store if they enable it (`docs/DEPLOYMENT.md`, security
checklist).
