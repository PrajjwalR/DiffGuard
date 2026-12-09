# Contributing to DiffGuard

Thanks for your interest in DiffGuard. Bug reports, documentation fixes, and focused pull
requests are welcome.

## Before you start

- For anything larger than a small fix, open an issue first to discuss the change.
- Design decisions are recorded in [docs/DECISIONS.md](docs/DECISIONS.md) and the structure in
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). A change that departs from them should say why.
- Security problems: do **not** open a public issue. See [SECURITY.md](SECURITY.md).

## Development setup

Requirements: Node.js 26 (see `.nvmrc`; `>=24.15` works) and pnpm 10.

```sh
pnpm install
pnpm dev          # API on http://127.0.0.1:3001, web app on http://localhost:5173
```

No AI key is needed to develop or test. The app works without one; only **Review with AI** and
**Investigate** need a provider key (see the README).

## Checks

Every pull request must pass:

```sh
pnpm check        # lint, type-check, unit and integration tests, formatting, production build
pnpm e2e          # end-to-end and accessibility tests in Chromium, Firefox, and WebKit
```

`pnpm e2e` needs Playwright's browsers once: `pnpm exec playwright install chromium firefox webkit`.

**Tests must never call a real AI API.** Use the in-memory fake providers (unit tests) or the
local fake provider server (`apps/api/src/test/fake-provider-server.ts`, `e2e/fake-provider.ts`).
The evaluation runner in `packages/review-eval` makes live, billed calls and is not part of the
checks.

## Guidelines

- Keep changes focused; one logical change per pull request.
- Add or update tests with every behaviour change.
- Follow the existing code style (ESLint and Prettier enforce most of it; `pnpm format` fixes
  formatting).
- Update the README or `docs/` when behaviour, configuration, or limits change.
- Never commit secrets, `.env` files, or build output. Test fixtures must use obviously fake
  values (for example `test-key-not-real-0000`).
- Privacy is a core property: code and keys must never be stored, logged, or sent anywhere the
  user did not ask for. Changes that touch this need tests that prove it.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
