# DiffGuard

AI-assisted code change review. DiffGuard compares two versions of your code, shows a
structured diff, and asks an AI model from the provider you choose (OpenAI, Anthropic Claude,
Google Gemini, OpenRouter, DeepSeek, xAI Grok, Mistral AI, Groq, Together AI, or Fireworks AI)
for a bug-focused, evidence-based review: likely bugs and regressions, each with its location, the code that
proves it, its impact, and a fix direction. It can take related files, a local project folder,
Git history, or a GitHub pull request as context, and every finding can be investigated further.

Licensed under the [MIT License](LICENSE). The workspace packages keep their original
`@ai-code-reviewer/*` scope.

## Status

All features below are implemented and tested. The public instance is prepared for Vercel
with Firebase Authentication and Bring Your Own Key ([docs/DEPLOYMENT.md](docs/DEPLOYMENT.md))
but is not deployed yet. Lint, type-check, unit and
integration tests, formatting, the production build, and the end-to-end suite in Chromium,
Firefox, and WebKit pass. Headings such as "Phase 4" refer to the development roadmap
([docs/PROJECT_ROADMAP.md](docs/PROJECT_ROADMAP.md)).

- **Accounts (Phase 11):** a public landing page at `/`; the reviewer at `/app` needs an
  account. Sign up with email and password (email verification) or Google, log in and out,
  reset a password, and delete the account (after confirming your identity). Accounts use
  Firebase Authentication; the API verifies the Firebase ID token on every request except
  `/api/health`. An account holds only your email and sign-in method: no code, reviews, or keys.
- **Bring Your Own Key (Phases 10 and 12):** on a public deployment, each user adds their own
  key for any of ten providers in **AI provider settings**, checks it (free: it only lists the
  key's models), and picks a model from the provider's live model list or types a model ID.
  Several providers' keys can be held at once and switched between. Keys stay in the tab's
  memory, travel only with AI requests, and are never stored or logged; users pay their
  provider directly. See [docs/PROVIDERS.md](docs/PROVIDERS.md) (where to get each key,
  provider-specific limitations) and the in-app **privacy page** (`/privacy.html`).
- **Compare (Phase 1):** paste two versions of a file and get a structured, line-numbered diff.
- **AI review (Phase 2):** click **Review with AI** to get a bug-focused, evidence-based review of
  the change, with severity, location, evidence, impact, and fix direction for each finding.
- **Related files (Phase 3):** add the files that call, implement, type, or test the changed
  code. The reviewer then checks how the change affects them and reports **cross-file**
  findings that point at both the change and the code it breaks.
- **Workspace (Phase 3.5):** dark and light themes, syntax-highlighted Unified/Split diff with
  word-level changes, side-by-side diff and review on desktop, and click-to-jump from any finding
  to the code (or a preview of the related file). Press `j`/`k` to move between findings.
  New here? Click **Try an example**.
- **Project folder (Phase 4 preview):** select or drop a local project folder. It is scanned
  in your browser and shown as a file tree with every exclusion explained. The reviewer finds
  the files related to the changed file (imports, importers, tests; JavaScript, TypeScript,
  Python), explains each suggestion, and adds the files you choose to the review. A
  **repository map** of related paths goes with the review, so the AI knows which related
  files it was not shown and can ask for them; one click adds them and reviews again.
- **Git history (Phase 6, read-only):** in a project folder that is a Git repository, click
  **Read Git history**, choose two versions (branches, tags, recent commits, or your
  uncommitted changes), and load a changed file's two versions into Step 1. Git data is read
  in your browser; nothing in the repository is changed and nothing is sent.
- **GitHub pull requests (Phase 7, read-only):** click **GitHub PR** in Step 1, paste a pull
  request URL, and load a changed file into Step 1; add the other changed files as related
  files with one click. Your browser talks to GitHub directly: our server never sees GitHub
  data. Public repositories need no login; for a private one you can paste a fine-grained,
  read-only token, which is kept only in the page's memory and forgotten when you close the
  panel.
- **Review a whole change (Stage 8.3):** in the Git history or GitHub panel, tick up to 5
  changed files and click **Review N files together**. Step 1 lists them, Compare shows each
  file in its own tab, and one AI review checks every file and how they fit together, within
  the same maximum size as a single-file review.
- **Security focus (Stage 8.4):** in the AI review panel, switch **Review focus** to
  **Security** to look only for security defects (injection, authorization, data exposure, XSS,
  SSRF, unsafe deserialization, weak cryptography), each traced from untrusted input to a
  sensitive operation in your code.
- **Investigate a finding (Phase 5):** open a finding and click **Investigate**. One focused AI
  check tries to confirm and to refute it and answers **Confirmed**, **Refuted**, or
  **Inconclusive**, quoting the code for and against (every quote is checked against your
  code; a verdict without a verified quote is shown as inconclusive). Refuted findings stay
  visible, struck through. Each click is one AI request; nothing runs automatically.

The reviewer sees **only what you give it**: the two versions of the changed file and the related
files you add. A project folder you select is scanned locally; only files you add to the review,
plus a map of related file paths (no contents; you can turn it off), are sent, and only when you
click Review with AI. The server never reads your file system. The reviewer never assumes that unsupplied files exist.
Findings are AI-generated assessments to verify, not confirmed bugs, and a clean review is not a
guarantee.
See [docs/PROJECT_ROADMAP.md](docs/PROJECT_ROADMAP.md).

## Known limitations

- **Not deployed yet.** The Vercel build is tested locally (`scripts/vercel-preview.mjs`) and
  accounts against the Firebase Auth Emulator; Google sign-in, email delivery, and the first
  deployment need the owner's Firebase and Vercel projects (`docs/DEPLOYMENT.md`).
- **Rate limits on Vercel** are per instance unless the optional Upstash Redis store is
  configured (ADR-061).
- **Review quality is measured on a small synthetic set with one free model**
  (`docs/EVALUATION.md`); findings are assessments to verify.
- **Input limits:** up to 5 changed files per review (60,000 characters / 2,000 lines per
  version, 270,000 in total), related files up to 20 files / 150,000 characters; syntax
  highlighting is skipped above 3,000 lines.
- **Secret detection is pattern-based.** It catches common credential formats only and cannot
  find every secret. Check files before sending them.
- **Project folders:** verified live in Chrome only; Firefox and Safari use a fallback and need
  a manual check ([docs/BROWSER_TESTING.md](docs/BROWSER_TESTING.md)).

See [docs/PROJECT_ROADMAP.md](docs/PROJECT_ROADMAP.md) for the full list.

## Tech stack

| Area            | Choice                                                                              |
| --------------- | ----------------------------------------------------------------------------------- |
| Monorepo        | pnpm workspaces                                                                     |
| Frontend        | React 19, Vite, TypeScript, CSS Modules                                             |
| Backend         | Node.js, Fastify 5, TypeScript                                                      |
| Shared contract | Zod 4 schemas + inferred types (`packages/shared`)                                  |
| AI providers    | Anthropic Claude (`@anthropic-ai/sdk`) or Google Gemini (REST), behind an interface |
| Accounts        | Firebase Authentication (client SDK); ID tokens verified on the API with `jose`     |
| Hosting         | Vercel (Build Output API: static web app + one Node.js function), or self-hosted    |
| Testing         | Vitest; Playwright end-to-end (Chromium, Firefox, WebKit); Firebase Auth Emulator   |
| Project folders | Browser Web Worker; `ignore` (.gitignore); `isomorphic-git` (Git, read-only)        |
| Quality         | ESLint (type-aware), Prettier, strict TypeScript                                    |

## Repository layout

```
apps/
  api/                 Fastify REST API
  web/                 React frontend
packages/
  shared/              Shared Zod schemas and types (incl. secret detection)
  repo-scan/           Browser-side project folder scanning (exclusions, .gitignore, limits)
  review-engine/       Framework-agnostic diff + AI review pipeline (no vendor SDKs)
  review-eval/         Review-quality evaluation set and scoring (live AI runs are opt-in)
e2e/                   Playwright end-to-end and accessibility tests
scripts/               Vercel build and local preview, deployment smoke test
docs/                  Roadmap, architecture, decision log, deployment, privacy
```

## Prerequisites

- **Node.js 26 LTS** (see `.nvmrc`; any version `>=24.15` works, see docs/DECISIONS.md ADR-009)
- **pnpm 10**, pinned via `packageManager`. Node 25+ no longer bundles Corepack, so install it with npm:
  ```sh
  npm install -g pnpm@10
  ```

## Setup

```sh
pnpm install
```

Environment variables are optional. Defaults work out of the box. To override them:

```sh
cp apps/api/.env.example apps/api/.env   # HOST, PORT, LOG_LEVEL, AI settings
cp apps/web/.env.example apps/web/.env   # VITE_API_PROXY_TARGET (dev proxy only)
```

## Run

```sh
pnpm dev          # API (http://127.0.0.1:3001) + web (http://localhost:5173) together
pnpm dev:api      # API only
pnpm dev:web      # web only
```

If port 5173 is busy, Vite picks the next free port and prints it.

Open the web URL: `/` is the landing page and `/app` the reviewer. Paste the original and
modified code, and click **Compare**. Without Firebase settings the app runs in **local mode**:
no accounts, and the reviewer opens directly (see [Accounts](#accounts-firebase-authentication)).

Check the API directly (local mode; with accounts on, every route except health needs
`Authorization: Bearer <Firebase ID token>`):

```sh
curl http://127.0.0.1:3001/api/health

curl -X POST http://127.0.0.1:3001/api/compare \
  -H 'content-type: application/json' \
  -d '{"original":"a\nb\n","modified":"a\nc\n","fileName":"example.ts"}'
```

Limits: 200,000 characters and 10,000 lines per version. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the request/response schema and error codes.

Production build:

```sh
pnpm build                          # builds shared → review-engine → api/web
pnpm --filter @ai-code-reviewer/api start   # runs apps/api/dist/server.js
```

## Accounts (Firebase Authentication)

Accounts are on when the web build has the `VITE_FIREBASE_*` variables and the API has
`FIREBASE_PROJECT_ID` (on Vercel the API reuses `VITE_FIREBASE_PROJECT_ID`). Without them,
local development stays as it was: no sign-in, and the API answers anyone who can reach it
(it only listens on `127.0.0.1` by default; never expose it that way).

To try accounts locally without a Firebase project, use the Auth Emulator (needs Java; a
`demo-` project ID needs no Firebase account):

```sh
npx firebase-tools emulators:start --only auth --project demo-diffguard   # http://127.0.0.1:9199
```

and set, in `apps/web/.env` and `apps/api/.env` respectively:

```sh
VITE_FIREBASE_API_KEY=demo-api-key
VITE_FIREBASE_AUTH_DOMAIN=demo-diffguard.firebaseapp.com
VITE_FIREBASE_PROJECT_ID=demo-diffguard
VITE_FIREBASE_APP_ID=1:000000000000:web:0000000000000000
VITE_FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9199
```

```sh
FIREBASE_PROJECT_ID=demo-diffguard
FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9199
```

Verification and reset emails are not sent by the emulator; their links appear in its log
and at `http://127.0.0.1:9199/emulator/v1/projects/demo-diffguard/oobCodes`. Google sign-in
in the emulator shows a test account picker. Real projects: see
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## AI review setup

There are two key modes (`AI_KEY_SOURCE`, ADR-057):

- **`user` (public deployments):** every user brings their own key in the app, for any of the
  ten providers in [docs/PROVIDERS.md](docs/PROVIDERS.md); the server holds no key and refuses
  to start with one. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). For local development set
  `AI_KEY_SOURCE=user` in `apps/api/.env` to use the same in-app key settings.
- **`server` (default, local use):** one key in `apps/api/.env` pays for every review, as
  described below.

In server mode, AI review needs an API key for the selected provider **on the server only**. It
is never sent to the browser. Server keys support two providers: `anthropic` (default) and
`gemini` (Google; has a free tier, handy for testing, but Google may use free-tier data to
improve its products). The other eight providers are available with user keys.
Without one, everything else works and `POST /api/review` returns `503 AI_REVIEW_NOT_CONFIGURED`.

1. Get a key at <https://console.anthropic.com>.
2. Put it in `apps/api/.env`, which is git-ignored:
   ```sh
   cp apps/api/.env.example apps/api/.env
   # then edit apps/api/.env:
   ANTHROPIC_API_KEY=sk-ant-...
   ```
3. Restart the API (`pnpm dev`). The log should say `AI review enabled`.

| Variable                      | Default          | Purpose                                                           |
| ----------------------------- | ---------------- | ----------------------------------------------------------------- |
| `AI_PROVIDER`                 | `anthropic`      | `anthropic` or `gemini`                                           |
| `ANTHROPIC_API_KEY`           | none             | Required when `AI_PROVIDER=anthropic`                             |
| `GEMINI_API_KEY`              | none             | Required when `AI_PROVIDER=gemini` (key from aistudio.google.com) |
| `AI_REVIEW_MODEL`             | provider default | `claude-opus-5-5` (anthropic) or `gemini-4-hydrogen` (gemini)     |
| `AI_REVIEW_EFFORT`            | `high`           | Anthropic only: `low` / `medium` / `high` / `xhigh` / `max`       |
| `AI_REVIEW_TIMEOUT_MS`        | `180000`         | Total time budget per review                                      |
| `AI_REVIEW_MAX_OUTPUT_TOKENS` | `32000`          | Output cap                                                        |
| `AI_REVIEW_REFUSAL_FALLBACK`  | `true`           | Anthropic only: retry refused requests on a fallback model        |

**Cost:** each click on Review sends both versions (plus any related files that are linked to
the change) to the provider and is billed by your
Anthropic account. Reviews never run automatically. Input is capped at 60,000 characters and
2,000 lines per version. Unchanged input never calls the provider.

Try it from the command line:

```sh
curl -X POST http://127.0.0.1:3001/api/review \
  -H 'content-type: application/json' \
  -d '{"original":"const t = items.reduce((s, i) => s + i, 0);\n","modified":"const t = items.reduce((s, i) => s + i);\n","fileName":"sum.js"}'
```

## Reviewing with related files (context)

1. Compare the two versions of the changed file (give it a **file name with its path**, e.g.
   `src/pricing.ts`, so imports of it can be matched).
2. In **Related files**, add callers, types/interfaces, and tests: **Add files** (picker), drag and
   drop, or **Paste a file**. Browsers only reveal a file's name, so edit each path to match your
   project (e.g. `cart.ts` → `src/cart.ts`).
3. Optional: **Check context** shows, without any AI call, which files relate to the change and
   whether each would be sent in full, as excerpts, or not at all, and why.
4. **Review with AI**. Cross-file findings are marked **Cross-file** and list the related code.

**Supported files:** text and code files with known extensions (JavaScript/TypeScript, Python,
Go, Rust, Java, Kotlin, Swift, Ruby, PHP, C#, C/C++, Dart, Scala, SQL, shell, HTML/CSS, JSON,
YAML, TOML, XML, Markdown, Vue, Svelte, GraphQL, Protobuf, `.txt`, `.h`, `Dockerfile`,
`Makefile`). Binary files, non-UTF-8 text, archives (ZIP), and unknown types are rejected.

**Secrets:** every related file is checked for credentials, in the browser and again by the
API, however it was added. A file with a private key or a recognizable API token (AWS, GitHub,
Anthropic, OpenAI, Google, Slack, Stripe live keys) is **blocked**: remove it or the secret.
A file with a possible secret (for example `password = "..."`, a URL with a password, or a JWT)
needs you to tick **"this is not a real secret"** before it can be sent. Contents are never
changed. Detection cannot find every secret.

**Limits:** up to 20 related files, 50,000 characters each, 150,000 characters in total. Paths
must be relative, without `.`/`..` segments, using letters, digits, spaces, and `. _ - / @ + ( ) [ ]`.

**How context is prepared** (no AI involved):

- **JavaScript/TypeScript** are parsed with the TypeScript parser (syntax only): imports,
  exports, functions, classes, methods, interfaces, types, and where names are used.
- **Python** is analyzed with patterns: imports, `def`/`class` blocks, and usage.
- The changed declarations are found from the diff. A related file counts as linked if it
  imports the changed file, uses a changed declaration, is imported by it, tests it, or is one
  import away from such a file.
- Analyzable files with no link are **not sent** (and you're told why); duplicate contents are
  not sent; files over 12,000 characters are sent as **excerpts** around the relevant lines.
- Other languages are sent in full without relationship analysis; name mentions are labelled
  as name matches only.

**What the AI can and cannot understand:** it can trace how the change affects the supplied
callers, implementations, types, and tests. It cannot see anything you did not supply, so it may
miss other callers, and it reports questions it could not answer under **What the AI could not
determine**. Every review's limitations list exactly which files were analyzed.

**How cross-file findings are validated:** the server checks every file path the AI cites against
the files it was actually shown, every line number against those files (and the shown excerpt
ranges), and every quote verbatim. Findings citing files that were not supplied are dropped;
impossible lines are shown as "exact lines unavailable"; unmatched quotes are flagged.

Try the context preview from the command line (no AI call):

```sh
curl -X POST http://127.0.0.1:3001/api/context/prepare \
  -H 'content-type: application/json' \
  -d '{"original":"export const f = (a) => a + 1;\n","modified":"export const f = (a) => a - 1;\n","fileName":"src/f.ts","context":[{"path":"src/use.ts","content":"import { f } from \"./f\";\nexport const x = f(1);\n"}]}'
```

## Project folder mode (Phase 4)

In **Related files**, switch to **Project folder (preview)** and click **Select folder** (or
drop a folder). The folder is read in your browser, in a background worker:

- **Never opened or read:** `.git`, `node_modules`, virtualenvs, vendor, build output and
  caches, editor settings, `.env*`, keys and certificates, `.npmrc`/`.netrc`, credentials and
  secrets files, lockfiles, minified files, binaries and media, and anything matched by your
  `.gitignore` files (nested ones included).
- **Shown:** files that can be analyzed with characters and estimated tokens, every excluded
  item grouped by reason, files blocked for credentials, and files with possible secrets.
- **Limits:** 50,000 entries, 20,000 files and 30 MB read, 512 KB per file. Larger folders are
  marked as incomplete; select a smaller folder (for example one package).
- **File tree:** browse the folder, select files or whole folders (checkboxes), search, and
  hide or show excluded items. Blocked files (credentials), files over 50,000 characters, and
  excluded items show their reason and cannot be selected. The selection bar shows selected
  files, characters, and estimated tokens against the review limits (20 files, 150,000
  characters). Keyboard: Tab into the tree, arrow keys to move, Right/Left to open/close,
  Space to select, Enter to open a folder or select a file, Home/End.
- **Suggested related files (Stage 4.3):** enter the changed file's path as the file name in
  Step 1 (or choose the file in the folder). The reviewer lists files that the changed code
  imports, files that import it, and their tests, up to two import steps away, ranked, with
  the reason for each (e.g. "Imported by the changed file (line 2)"). New imports in Version B
  count; imports the change removed are flagged. Guesses (path aliases, module roots, tests
  matched by name only) are marked **Uncertain** and never selected automatically.
  Imports that cannot be followed are listed: not found, excluded, packages, and computed
  paths. Imports are detected in JavaScript, TypeScript, and Python only.
- **Adding to the review:** certain suggestions that fit the limits are preselected; change
  the selection in the list or the tree, then click **Add N files to the review**. The files
  are re-read (a file changed since the scan is not added), checked again for credentials, and
  copied into Related files, where they behave exactly like manually added files (possible
  secrets still need your confirmation). The 20-file and 150,000-character limits count
  manual and folder files together.
- **Repository map (Stage 4.4):** when the changed file is found in the folder, the review
  also sends a map of up to 200 related file paths with how each relates to the changed file
  (at most 8,000 characters, counted in the 150,000-character limit; never file contents).
  The **Repository map** card shows exactly what is sent and has a switch to turn it off. The
  AI uses it to know what it was not shown, and may list up to 5 **Files the AI asked to see**;
  **Add … and review again** reads them from the folder, adds them to Related files, and sends
  one new review (it stops and explains if a file can't be added or needs your confirmation).
- **Privacy:** scanning, the dependency graph, and suggestions run in your browser; nothing is
  uploaded. Selecting or adding files sends nothing: files you added, and the repository map
  (paths only, unless you turned it off), are sent to the configured AI provider only when you
  click **Review with AI** (or to the local API when you
  click **Check context**, which uses no AI). Folder access is not remembered and ends when you
  clear the folder, select another one, or leave the page. Chrome's fallback may say
  "upload"; that only lets the page read the files locally.

## Quality checks

```sh
pnpm lint           # ESLint (type-aware)
pnpm typecheck      # tsc across all packages
pnpm test           # Vitest across all packages
pnpm format:check   # Prettier (use `pnpm format` to fix)
pnpm check          # all of the above + production build
pnpm e2e            # end-to-end tests and WCAG 2.1 AA accessibility audits (axe-core) in Chromium, Firefox, and WebKit
pnpm e2e:perf       # large-repository measurements (10,000+ files) in all three engines
pnpm e2e:auth       # accounts end to end against the Firebase Auth Emulator (Chromium; needs Java)
```

Review quality is measured with `packages/review-eval` (synthetic changes with known answers;
live AI calls, so it runs only by hand, never in the checks): see
[docs/EVALUATION.md](docs/EVALUATION.md).

The end-to-end tests need Playwright's browser engines once: `pnpm exec playwright install
chromium firefox webkit` (≈ 1 GB, downloaded from Playwright's CDN). They build the web app,
start it and a local API **without any AI provider**, and answer review requests inside the
browser, so they never call a paid AI API.

**Tests never call a paid AI API.** The review engine is tested with in-memory fake providers,
the API routes with an injected fake provider, the Anthropic adapter with the real SDK over
a fake `fetch`, the Gemini and OpenAI-compatible adapters and model discovery with canned
responses, and Bring Your Own Key end to end against a local fake provider server, so you can
run the full suite without an API key.

## Documentation

- [Roadmap](docs/PROJECT_ROADMAP.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Decision log](docs/DECISIONS.md)
- [Browser testing checklist](docs/BROWSER_TESTING.md)
- [Evaluation results](docs/EVALUATION.md)
- [Release readiness](docs/RELEASE_READINESS.md)
- [AI providers](docs/PROVIDERS.md)
- [Deployment](docs/DEPLOYMENT.md)
- [Privacy](docs/PRIVACY.md)
- [Privacy (in-app page source)](apps/web/public/privacy.html)

## Contributing, security, and license

- [Contributing guide](CONTRIBUTING.md)
- [Code of conduct](CODE_OF_CONDUCT.md)
- [Security policy](SECURITY.md): report vulnerabilities privately, not in public issues.
- [MIT License](LICENSE)
