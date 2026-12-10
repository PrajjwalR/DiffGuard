# Contributing to DiffGuard

Thanks for your interest in DiffGuard. Bug reports, documentation fixes, and focused pull
requests are welcome. Issues labelled
[`good first issue`](https://github.com/PrajjwalR/DiffGuard/labels/good%20first%20issue) and
[`help wanted`](https://github.com/PrajjwalR/DiffGuard/labels/help%20wanted) are good places
to start; questions and ideas go to
[Discussions](https://github.com/PrajjwalR/DiffGuard/discussions).

## Before you start

- For anything larger than a small fix, open an issue first to discuss the change.
- Design decisions are recorded in [docs/DECISIONS.md](docs/DECISIONS.md) and the structure in
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). A change that departs from them should say why.
- Security problems: do **not** open a public issue. See [SECURITY.md](SECURITY.md).
- Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## 1. Fork and clone

Fork the repository on GitHub, then:

```sh
git clone https://github.com/<your-username>/DiffGuard.git
cd DiffGuard
git remote add upstream https://github.com/PrajjwalR/DiffGuard.git
```

## 2. Install

Requirements: **Node.js 26** (see `.nvmrc`; any version `>=24.15` works) and **pnpm 10**
(the exact version is pinned in `package.json`). Node 25+ does not bundle Corepack, so install
pnpm with npm:

```sh
npm install -g pnpm@10
pnpm install
```

## 3. Configure (optional)

Everything works without configuration; only **Review with AI** and **Investigate** need an AI
provider key. To change settings, copy the examples (the copies are git-ignored):

```sh
cp apps/api/.env.example apps/api/.env   # API: host, port, AI provider and key mode, limits
cp apps/web/.env.example apps/web/.env   # web: dev-server proxy target only
```

Two ways to try AI review locally:

- **Server key** (default, `AI_KEY_SOURCE=server`): put `GEMINI_API_KEY` or `ANTHROPIC_API_KEY`
  in `apps/api/.env`. Every review is billed to that key.
- **Bring Your Own Key** (`AI_KEY_SOURCE=user`, as on a public deployment): leave both keys
  unset and add your key in the app's **AI provider settings**; it stays in the tab's memory.

Accounts (Firebase Authentication) are off without the `VITE_FIREBASE_*` and
`FIREBASE_PROJECT_ID` settings: the reviewer then opens directly at `/app` (local mode). To work
on sign-in, run the Firebase Auth Emulator as described in the README's
[Accounts](README.md#accounts-firebase-authentication) section; no Firebase account is needed.

Never commit `.env` files or real keys.

## 4. Run

```sh
pnpm dev          # API on http://127.0.0.1:3001 and web app on http://localhost:5173
pnpm dev:api      # API only
pnpm dev:web      # web app only
```

## 5. Test

```sh
pnpm check        # lint, type-check, unit and integration tests, formatting, production build
pnpm e2e          # end-to-end and accessibility tests in Chromium, Firefox, and WebKit
pnpm e2e:auth     # accounts end to end against the Firebase Auth Emulator (needs Java)
```

Individual steps: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm format:check` (and
`pnpm format` to fix formatting), `pnpm build`. Tests for one package:
`pnpm --filter @ai-code-reviewer/api test`.

`pnpm e2e` needs Playwright's browser engines once (about 1 GB):
`pnpm exec playwright install chromium firefox webkit`.

**Tests must never call a real AI API.** Use the in-memory fake providers (unit tests) or the
local fake provider server (`apps/api/src/test/fake-provider-server.ts`, `e2e/fake-provider.ts`).
The evaluation runner in `packages/review-eval` makes live AI calls, is run only by hand, and
is not part of the checks.

## 6. Submit a pull request

1. Sync with upstream and create a branch:
   ```sh
   git fetch upstream
   git switch -c fix/short-description upstream/main
   ```
2. Make your change with tests, then run `pnpm check` (and `pnpm e2e` if the web app changed).
3. Commit with a short, imperative summary line (for example
   `Fix line numbers in split diff for empty files`), and push to your fork:
   ```sh
   git push -u origin fix/short-description
   ```
4. Open a pull request against `main` and fill in the template.

CI runs `pnpm check`, builds and smoke-tests the Vercel output, and runs `pnpm e2e:auth` on
every pull request; all must pass before review. Pull requests are
squash-merged, so the final commit message can be adjusted then.

## Guidelines

- Keep changes focused; one logical change per pull request.
- Add or update tests with every behaviour change.
- Follow the existing code style (ESLint and Prettier enforce most of it).
- Keep the boundaries in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): no review logic in the
  web app, AI providers only behind the provider interface, shared types in `packages/shared`.
- Update the README or `docs/` when behaviour, configuration, or limits change.
- Never commit secrets, `.env` files, or build output. Test fixtures must use obviously fake
  values (for example `test-key-not-real-0000`).
- Privacy is a core property: code and keys must never be stored, logged, or sent anywhere the
  user did not ask for. Changes that touch this need tests that prove it.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
