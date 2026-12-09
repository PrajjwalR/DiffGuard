# Privacy

The user-facing privacy and security page is `apps/web/public/privacy.html`, served at
`/privacy.html` and linked from the review panel and the AI provider settings. It is the single
source of truth; keep it in step with the implementation:

- what is sent where (comparing, reviewing, investigating, GitHub loading),
- the API key lifecycle (tab memory only, sent only with AI requests, never stored or logged),
- what is kept (nothing on the server; request logs with client IPs; the theme choice in the
  browser; the provider's own terms),
- the protections and the limitations.

Claims on that page are covered by tests: `apps/api/src/byok.test.ts` (keys never in responses,
errors, logs, or other requests), `apps/web/src/App.byok.test.tsx` (never in storage, cookies,
URLs, or the page), `apps/api/src/hosting.test.ts` (no-store, headers), and
`e2e/production.spec.ts` (the deployed setup in three engines). When the implementation
changes what is sent or kept, update the page in the same change.

Operators must add their log retention period and contact details before going live
(`docs/DEPLOYMENT.md`, security checklist).
