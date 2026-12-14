# Architecture Decision Log

Significant technical decisions, newest last. Each entry records what was decided, why, and what
else was considered. Superseded decisions stay in the log with their status updated.

**Status values:** Accepted · Proposed (awaiting owner approval) · Superseded

---

## ADR-001: Monorepo with pnpm workspaces and the initial stack

- **Phase:** A (2026-11-26) · **Status:** Accepted (owner-directed)
- **Decision:** A single pnpm-workspace monorepo containing `apps/web` (React + Vite),
  `apps/api` (Fastify REST), and `packages/*` for shared code. TypeScript throughout, Zod for
  shared schemas, Vitest for tests, ESLint + Prettier for code quality.
- **Reason:** The web app and API share a contract (types + validation). One repo keeps them in
  lockstep, and pnpm's strict `node_modules` prevents packages from relying on undeclared deps.
  Fastify gives fast, schema-friendly HTTP with first-class TypeScript support.
- **Alternatives:** Separate repos (contract drift, version juggling); npm/Yarn workspaces
  (looser dependency isolation); Express (weaker TS ergonomics, no built-in schema pipeline);
  Next.js full-stack (couples UI and API deployment; review logic is not web-specific).
- **Deferred by design:** PostgreSQL (later phase) and any AI provider (Phase 2+).

## ADR-002: The owner is the sole Git author

- **Phase:** A (2026-11-26) · **Status:** Accepted (owner-directed)
- **Decision:** Claude never commits, pushes, rewrites history, creates or merges PRs, or
  publishes. Codified in local Claude Code project rules
  and backstopped by permission deny rules (kept out of the public repository).
- **Reason:** The owner keeps full control over and accountability for repository history.
- **Alternatives:** Instruction-only (no settings backstop). Rejected because a mechanical guard is
  cheap and catches mistakes, while the skill remains the authoritative rule since pattern-based
  deny rules can't catch every variant.

## ADR-003: Toolchain version pins for Node 20

- **Phase:** A (2026-11-26) · **Status:** Superseded by ADR-009 (TypeScript and pnpm pins still apply)
- **Decision:**
  - Node baseline `>=20.19.0` (the only version installed on the dev machine).
  - **TypeScript pinned to `~6.0.3`**, not 7.x: `typescript-eslint` 8.x supports `<6.1.0` only,
    and type-aware linting is more valuable now than the TS 7 native compiler's speed.
  - **Vitest 4.1**, not 5.x: Vitest 5 requires Node ≥ 22.
  - **pnpm 10.34.9**, not 12.x: the installed Corepack (0.34) cannot launch pnpm 12.
- **Reason:** Keep every tool on a version that is officially supported together.
- **Alternatives:** Upgrade Node to 22/24 LTS first (preferred long-term, see open questions);
  run TS 7 without type-aware linting (loses bug-catching rules).
- **Revisit:** Node 20 reached end-of-life in April 2026. Moving to Node 22 or 24 LTS unlocks
  Vitest 5. TS 7 becomes viable once typescript-eslint supports it.

## ADR-004: Uniform API error contract

- **Phase:** A (2026-11-26) · **Status:** Accepted
- **Decision:** Every non-2xx API response has the shape `{ error: { code, message } }`, defined
  once as `apiErrorResponseSchema` in `packages/shared`. 5xx responses always return
  `INTERNAL_ERROR` / "Internal server error". The real error is logged server-side, never sent.
- **Reason:** Clients handle errors uniformly. Internal details (stack traces, secrets in error
  messages) can't leak. This matters for a tool that will process user code.
- **Alternatives:** Fastify's default error body (`statusCode`/`error`/`message`), which is less
  explicit and exposes 5xx messages; RFC 9457 Problem Details (more ceremony than we need now;
  can be adopted later if external API consumers appear).

## ADR-005: Workspace packages consumed from TypeScript source via a `source` export condition

- **Phase:** A (2026-11-26) · **Status:** Accepted
- **Decision:** Internal packages declare
  `exports: { ".": { "source": "./src/index.ts", "types": "./dist/index.d.ts", "default": "./dist/index.js" } }`.
  The `source` condition is enabled in `tsconfig.base.json` (`customConditions`), in Vite/Vitest
  (`resolve.conditions`), and in the API dev script (`tsx --conditions=source`). Production
  (`node dist/server.js`) uses the compiled `dist` output.
- **Reason:** In development, edits to `packages/shared` are picked up instantly by the API, web
  app, type-checker, and tests without a separate watch/build step. Production still runs plain
  compiled JavaScript.
- **Alternatives:** Always build packages first (slower feedback, stale-dist bugs); TS project
  references (solves type-checking only, not runtime); bundling the API (extra tooling).
- **Consequence:** `pnpm build` must build packages before apps. `pnpm -r` does this in
  dependency order automatically.

## ADR-006: Vite dev proxy instead of CORS

- **Phase:** A (2026-11-26) · **Status:** Accepted for development; production hosting TBD
- **Decision:** The browser calls same-origin `/api/*`; the Vite dev server forwards it to the API.
  No CORS plugin is installed.
- **Reason:** Avoids a dependency and a security-sensitive configuration surface. The frontend
  code uses relative URLs that work unchanged behind a reverse proxy in production.
- **Alternatives:** `@fastify/cors` with an origin allow-list. Needed only if web and API are
  later served from different origins.

## ADR-007: CSS Modules + CSS custom properties for styling

- **Phase:** A (2026-11-26) · **Status:** Accepted
- **Decision:** Component styles in colocated `*.module.css` files; design tokens (colors, spacing)
  as CSS custom properties in `apps/web/src/styles/global.css`, with a dark-mode override.
- **Reason:** Locally scoped, modular CSS with zero extra dependencies (Vite supports it natively).
- **Alternatives:** Tailwind (adds a build dependency and a utility-class convention); CSS-in-JS
  (runtime cost, extra dependency); a component library (premature before the UI is designed).

## ADR-008: `packages/review-engine` reserved, not scaffolded

- **Phase:** A (2026-11-26) · **Status:** Superseded in Phase 1 (now a real package, see ADR-011)
- **Decision:** The directory contains only a README describing its intended boundary. It is not
  a workspace package yet (no `package.json`), so it adds no build/test surface.
- **Reason:** Avoid empty placeholder code. It becomes a real package when Phase 1 introduces diff logic.

## ADR-009: Upgrade to Node 26 LTS and Vitest 5

- **Phase:** A sign-off (2026-11-26) · **Status:** Accepted (owner approved upgrading off Node 20)
- **Decision:** Target Node 26 LTS (`.nvmrc` = 26, `engines` = `>=24.15.0`). Vitest moves to 5.x.
  `@types/node` tracks the minimum supported major (24). TypeScript stays pinned to 6.0.x and
  pnpm to 10.x (the ADR-003 reasons for those still hold).
- **Reason:** Node 20 is end-of-life. The owner chose to upgrade. Node 26 was already installed
  on the dev machine and is the current Active LTS line, so it was chosen over 24. The `engines`
  range still allows Node 24 LTS (24.15+, needed by jsdom).
- **Consequence:** Node 25+ no longer bundles Corepack, so pnpm is installed with
  `npm install -g pnpm@10` instead of `corepack enable`.
- **Alternatives:** Node 24 LTS (fully supported by the `engines` range, but would need a new install).

## ADR-010: Project review skill named `review-standards`

- **Phase:** A sign-off (2026-11-26) · **Status:** Accepted (owner approved)
- **Decision:** The project's review-standards skill is named `review-standards`
  (originally `code-review`); it is a local Claude Code skill, not part of the public repository.
- **Reason:** Claude Code ships a built-in `/code-review` command. A project skill with the same
  name could shadow it or be shadowed by it.

## ADR-011: Phase 1 diff engine: single-file, line-based, jsdiff with a bounded fallback

- **Phase:** 1 (2026-11-26) · **Status:** Accepted (owner approved Phase 1, including this scope)
- **Decision:**
  - Input is **one file**: two pasted versions plus an optional file name and language.
  - Diff granularity is **lines**, after normalizing CRLF/CR to LF. Each diff line carries both
    old and new line numbers. Hunks follow unified-diff conventions with 3 context lines by default.
  - Algorithm: `diff` (jsdiff 9, BSD-3-Clause, zero dependencies) `diffArrays`, capped at
    `maxEditLength = 2000`. Above the cap, a correct but non-minimal block replacement is
    returned (`minimal: false`).
  - Limits: 200,000 characters and 10,000 lines per version, plus a 4 MiB raw body cap on the route.
- **Reason:** Line numbers per line are what later phases need to anchor findings. jsdiff is a
  mature, widely used Myers implementation, so it's less risky than writing our own. The call is
  synchronous. Measured on 10k-line inputs, `maxEditLength` bounds the worst case at about 150 ms
  (versus a 1.5 s event-loop block with jsdiff's `timeout` option), and the fallback keeps
  completely rewritten files usable instead of failing.
- **Alternatives:** Hand-written Myers (no dependency, but more correctness risk); `timeout`
  instead of `maxEditLength` (blocks longer, non-deterministic); running the diff in a worker
  thread (more complexity than needed at these limits); character/word-level diffs (deferred;
  could be added for display inside changed lines later); multi-file input (deferred).

## ADR-012: Request validation with an explicit `parseRequest()` helper

- **Phase:** 1 (2026-11-26) · **Status:** Accepted (owner approved; resolves the Phase A open question)
- **Decision:** Route handlers call `parseRequest(schema, request.body)`, which runs Zod
  `safeParse` and throws `ApiError(400, 'VALIDATION_ERROR', …)` with `path: message` details.
  Fastify's built-in JSON-schema validation and `fastify-type-provider-zod` are not used.
- **Reason:** The same Zod schemas are used by the web client. The helper is about 15 lines with
  no dependency, and errors go through our uniform error contract (ADR-004).
- **Alternatives:** `fastify-type-provider-zod` (typed handlers and response serialization, but
  an extra dependency and Zod-version coupling). Worth revisiting if many routes appear.

## ADR-013: Frontend component tests with jsdom + React Testing Library

- **Phase:** 1 (2026-11-26) · **Status:** Accepted
- **Decision:** `apps/web` tests run in `jsdom` and use `@testing-library/react`,
  `@testing-library/user-event`, and `@testing-library/jest-dom` matchers. `fetch` is mocked, so
  no server is needed.
- **Reason:** The UI now has real workflow states (loading, error, result, stale, over-limit)
  worth testing as a user would use them. Phase 2's UI states depend on the same setup.
- **Alternatives:** Browser-based E2E (Playwright): more realistic but heavier; may be added
  later for a few critical flows.

## ADR-014: AI provider abstraction: `AiProvider` in the engine, adapters in the API

- **Phase:** 2 (2026-11-26) · **Status:** Accepted, pending owner review of Phase 2
- **Decision:** The engine defines one small interface, `AiProvider.generateStructured()`, plus
  a provider-neutral `ProviderError`. The Anthropic adapter (`apps/api/src/providers/anthropic.ts`)
  is the only code that imports a vendor SDK. `AI_PROVIDER` selects the adapter.
- **Reason:** Review logic stays testable with in-memory fakes and SDK-free. Switching or
  adding a provider means one adapter file. The API is the composition root that holds secrets.
- **Alternatives:** Adapters inside `review-engine` (puts SDKs and credentials into the core
  library); a generic multi-provider framework or LangChain-style layer (abstraction for
  providers we don't use yet, which the brief asked us to avoid).

## ADR-015: Anthropic Claude as the initial provider, with structured outputs and streaming

- **Phase:** 2 (2026-11-26) · **Status:** Accepted, pending owner review of Phase 2
- **Decision:**
  - Provider: Anthropic Messages API via `@anthropic-ai/sdk`.
  - Defaults: model `claude-opus-5-5`, effort `high`, thinking left at the model's adaptive
    default with display omitted (so no chain-of-thought is returned), streaming with
    `finalMessage()`, 32k max output tokens.
  - Output: native structured outputs (`output_config.format`, JSON Schema).
  - Refusals: server-side refusal fallback (`fallbacks: "default"`, beta
    `server-side-fallback-2026-07-01`) for models that support it. It can be disabled with
    `AI_REVIEW_REFUSAL_FALLBACK=false`.
  - Everything is configurable via env.
- **Reason:** Claude is a strong code-reasoning model, and native structured outputs avoid
  fragile text parsing. Effort `high` because review is intelligence-sensitive (Opus 5.5 defaults
  to `medium`). Streaming avoids HTTP timeouts on long reviews. The application uses the API
  directly and has no dependency on Claude Code.
- **Alternatives:** Other providers (no technical reason to prefer one; the abstraction keeps
  the option open); tool-use for structured output (forced `tool_choice` is unsupported on
  Opus 5.5, and structured outputs are the documented path); non-streaming requests (timeout
  risk at large `max_tokens`).

## ADR-016: Two-layer output validation with per-finding normalization

- **Phase:** 2 (2026-11-26) · **Status:** Accepted, pending owner review of Phase 2
- **Decision:**
  - The provider's JSON Schema comes from a Zod schema, stripped to the supported subset.
  - The response is then re-validated with Zod: the envelope strictly, findings one by one.
  - Invalid findings are dropped and counted, with `analysisComplete: false`.
  - Line numbers are checked against the actual file. Invalid ones become
    `precision: "unavailable"`; we never guess.
  - Evidence is matched verbatim (`evidenceVerified`).
  - Duplicates are removed and IDs assigned on the server.
  - An invalid envelope gets one retry, then `INVALID_MODEL_OUTPUT`.
- **Reason:** AI output is untrusted. Constrained decoding prevents most format errors, but not
  wrong line numbers or invented evidence. Dropping one bad finding is better than failing a
  whole review, and the user is told.
- **Alternatives:** Trust structured output alone (misses semantic errors); fail the whole
  review on any invalid finding (fragile); repair prompts that feed errors back to the model
  (more cost and complexity; may be revisited).

## ADR-017: Confidence as ordinal evidence strength, not a probability

- **Phase:** 2 (2026-11-26) · **Status:** Accepted, pending owner review of Phase 2
- **Decision:** `confidence` is `high | medium | low`, defined as evidence strength (traced /
  depends on unseen code / needs verification). The UI shows "Strong evidence", "Likely", and
  "Needs verification". No percentages.
- **Reason:** Model self-reported scores are not calibrated. A number like "87%" would imply a
  precision we don't have. The three levels map directly to the review-standards statuses.
- **Alternatives:** Numeric 0–1 or 0–100 scores. Reconsider only after calibration against
  labelled data.

## ADR-018: The server recomputes the diff for reviews

- **Phase:** 2 (2026-11-26) · **Status:** Accepted, pending owner review of Phase 2
- **Decision:** `POST /api/review` accepts the same inputs as `/api/compare` (without
  `contextLines`) and calls `computeDiff` itself. It does not accept a client-supplied diff.
- **Reason:** The browser is outside the trust boundary. A forged diff could misrepresent
  what is being reviewed. Recomputing costs milliseconds and reuses the Phase 1 engine unchanged.
- **Alternatives:** Send the diff from the client (untrusted); persist comparisons and review by
  ID (needs storage, deferred with PostgreSQL).

## ADR-019: Bounded cost and failure policy for reviews

- **Phase:** 2 (2026-11-26) · **Status:** Accepted, pending owner review of Phase 2
- **Decision:**
  - Review input is capped at 60,000 characters and 2,000 lines per version (`REVIEW_LIMITS`),
    with a 1 MiB body cap.
  - One total time budget (`AI_REVIEW_TIMEOUT_MS`, default 180 s).
  - At most one engine retry (invalid output only) and one SDK retry (transient HTTP errors).
    _Superseded on 2026-12-08 by the amendment below._
  - A client disconnect aborts the provider call.
  - Unchanged input never calls the provider.
  - Reviews start only from an explicit click.
  - `ReviewError` codes map to HTTP statuses with a `retryable` flag. `ApiError` messages now
    pass through at 5xx (they are user-safe by construction), while unexpected errors stay masked.
- **Reason:** Reviews cost money and can carry sensitive code. Every path must be bounded and
  predictable, and the UI needs to know whether offering Retry makes sense.
- **Alternatives:** Per-user quotas or rate limiting (out of scope for Phase 2, single local
  user); unlimited retries (cost risk).
- **Amendment (2026-12-08, owner-approved automatic retry policy):**
  - **One bound for everything:** a review or investigation makes at most **2 provider calls**
    in total (`MAX_PROVIDER_CALLS`), whatever the reason. Before, the engine's invalid-output
    retry and the adapters' own retry could stack to 4.
  - **What is retried (once):** HTTP 429, 500, 502, 503, and network timeouts
    (`isTransientProviderError`, `packages/review-engine/src/ai/retry-policy.ts`), plus
    unreadable output (as before). Never retried: authentication failures and invalid keys,
    rejected or malformed requests (400, 404), 504 and other statuses, connection failures that
    are not timeouts, refusals, truncation, validation failures beyond the shared bound, and
    cancellation.
  - **Backoff:** exponential and bounded (1 s · 2^(n−1), at most 4 s; with one retry, 1 s), only
    if it fits in the remaining time budget, and cancelled with the request.
  - **One place decides:** `callStructured` in the engine. Adapters make exactly one call and
    report the HTTP status or timeout in `ProviderError.details`; the Gemini adapter's own retry
    (ADR-022 follow-up) was removed and the Anthropic SDK runs with `maxRetries: 0`.
  - **Communicated:** results carry `metadata.providerCalls` and a limitation naming the reason;
    the review and investigation panels show "Answered on the second attempt"; a failure after a
    retry says "The server already retried once automatically"; the waiting text says a retry may
    happen; the server logs each retry without content.
  - **Evaluation is separate:** the header `x-ai-auto-retry: off` limits a request to exactly one
    provider call (it can only reduce calls). The evaluation runner always sends it and stops if a
    response reports anything but one call.
  - No provider switching and no paid provider; the provider stays as configured.

## ADR-020: Versioned prompts

- **Phase:** 2 (2026-11-26) · **Status:** Accepted, pending owner review of Phase 2
- **Decision:** Prompts are `ReviewPrompt` objects with a version id (`review-v1`), stored in
  `packages/review-engine/src/review/prompts/`. Behavior changes add a new version. Results
  record `metadata.promptVersion`.
- **Reason:** Review quality will be tuned over time. Every result must be traceable to the
  prompt that produced it, and versions must be comparable side by side.

## ADR-021: `pnpm check` includes `pnpm build`

- **Phase:** 2 (2026-11-26) · **Status:** Accepted
- **Decision:** The full check runs the production build after lint, typecheck, test, and format.
- **Reason:** During Phase 2 the review engine type-checked but failed to build (`AbortSignal`
  types were only visible through test config). Build configs differ from typecheck configs, so
  the build must be part of the gate. The engine now declares `types: ["node"]` explicitly.

## ADR-022: Gemini provider for free testing

- **Phase:** 2 follow-up (2026-12-03) · **Status:** Accepted (owner moved on to Phase 3)
- **Decision:** Add a second adapter, `gemini`, selected with `AI_PROVIDER=gemini` and
  `GEMINI_API_KEY`. Default model `gemini-4-hydrogen` (free tier). `AI_REVIEW_MODEL` now defaults
  per provider. Anthropic stays the default provider.
- **Reason:** The owner wants to test the review pipeline end to end without buying API
  credits. Gemini has a free tier and JSON-schema structured output, so the existing validation
  applies unchanged.
- **How:** plain `fetch` against `v1beta/models/{model}:generateContent` with
  `responseJsonSchema`; no new dependency. The key goes in the `x-goog-api-key` header, never the
  URL. `AI_REVIEW_EFFORT` and `AI_REVIEW_REFUSAL_FALLBACK` are Anthropic-only; Gemini uses the
  model's default thinking level.
- **Trade-off:** Google may use free-tier inputs to improve its products, so free-tier testing
  should use non-sensitive code. Gemini review quality says nothing about Claude review quality.
- **Follow-up:** the free models are often overloaded (`503 high demand`), so the adapter retried
  one transient failure (429/5xx/network) after 2 s. _Replaced on 2026-12-08 by the engine-wide
  policy in the ADR-019 amendment; the adapter no longer retries._ The owner's local `.env` uses
  `gemini-3.5-flash-lite`, which was the most available model when tested.

## ADR-023: Related files are supplied explicitly, read in the browser, no ZIP

- **Phase:** 3 (2026-12-03) · **Status:** Accepted (Phase 3 approved)
- **Decision:** Context files are added with a multi-file picker, drag and drop, or by pasting a
  path and content. The browser reads each file as strict UTF-8 text and sends `{ path, content }`
  JSON. ZIP upload is not supported. Paths are editable labels, never file-system paths.
- **Reason:** Keeps the minimal-permission model (only what the user picks; no folder or
  repository access) and avoids a server-side archive extractor and its attack surface
  (traversal, zip bombs, symlinks) for a 20-file limit. No upload storage is needed.
- **Consequences:** Browsers expose only file names, so users may need to edit paths for import
  matching (duplicates such as two `index.ts` files are flagged). ZIP security tests from the
  Phase 3 brief do not apply; path, binary, size, and duplicate validation tests do.

## ADR-024: Syntax-only TypeScript parser for JS/TS, patterns for Python

- **Phase:** 3 (2026-12-03) · **Status:** Accepted (Phase 3 approved)
- **Decision:** `packages/review-engine` depends on `typescript` (~6.0.3, same as the toolchain)
  at runtime and uses only `createSourceFile` (no type checker, no program, no module
  resolution). Python uses line patterns. Other languages are sent without relationship
  analysis; changed names are found by whole-word search and labelled "name match".
  `detectLanguage` moved to `packages/shared` so the web app can label files.
- **Reason:** Accurate imports, declarations, and line ranges for the most common languages
  without building a compiler or language server; regexes alone misread comments, strings, and
  multi-line constructs.
- **Trade-off:** About 9 MB extra runtime dependency in the API; no type-level understanding
  (relationships are syntactic, and the prompt treats them as hints).

## ADR-025: Context limits and relevance selection

- **Phase:** 3 (2026-12-03) · **Status:** Accepted (Phase 3 approved)
- **Decision:** `CONTEXT_LIMITS`: 20 files, 50,000 characters per file, 150,000 in total;
  enforced in the UI and by the shared schema. Review body limit raised from 1 MiB to 2 MiB.
  Before prompting, analyzable files with no import/reference link to the changed code are
  excluded, duplicate contents are excluded, and files over 12,000 characters are sent as
  excerpts (±15 lines around relevant lines plus imported declarations) with their real line
  numbers. Files whose language cannot be analyzed are sent in full.
- **Reason:** Cost and review quality: unrelated code adds tokens and invites speculative
  findings. Every exclusion and excerpt is reported (UI, `metadata.context`, limitations), so
  nothing is silently dropped.
- **Trade-off:** Static linking can miss real relationships (dynamic dispatch, aliases it can't
  resolve); such files are reported as "not sent" with the reason, and the user can see this
  with **Check context** before reviewing.

## ADR-026: Separate prompt version `review-context-v1`

- **Phase:** 3 (2026-12-03) · **Status:** Accepted (Phase 3 approved)
- **Decision:** Reviews with at least one related file to send use the new `review-context-v1`
  prompt and output schema. Reviews without context, or whose related files were all excluded,
  use `review-v1` unchanged.
- **Reason:** `review-v1` is released and must not change in place (ADR-020); Phase 2 behavior
  stays byte-for-byte identical. The context prompt adds: files-as-hints summary, never invent
  callers/files, the supplied files may not be the only callers, root-cause-plus-related instead
  of one finding per caller, and unknowns go to `missingContext` rather than becoming findings.

## ADR-027: Cross-file findings extend the existing finding, validated server-side

- **Phase:** 3 (2026-12-03) · **Status:** Accepted (Phase 3 approved)
- **Decision:** `ReviewFinding` keeps its Phase 2 shape and gains `origin`
  (`changed_file` | `cross_file`, default `changed_file`) and `related[]` (default `[]`, at most
  3: file, location, relationship, verbatim evidence, `evidenceVerified`). Locations may use side
  `context`. The result gains `summary.missingContext` and `metadata.context`.
- **Validation:** paths are matched (normalized, case-insensitive) against files **shown to the
  model**; a primary location in any other file drops the finding, a related one is dropped;
  lines must exist and lie inside the shown ranges, otherwise "unavailable"; evidence must
  appear in that file's shown lines. `origin` is computed by the server from validated locations.
- **Reason:** Backward compatibility for the UI and tests, and a single trust boundary: AI file
  paths and line numbers are never displayed unless they match supplied code.

## ADR-028: Free context preview endpoint

- **Phase:** 3 (2026-12-03) · **Status:** Accepted (Phase 3 approved)
- **Decision:** `POST /api/context/prepare` takes a review request and returns the context
  builder's `ContextSummary` without calling any AI provider.
- **Reason:** Lets users see what a review would send (and why files are excluded or excerpted)
  before spending money, which matters because context multiplies input size.

## ADR-029: Dark-first design system with tokens, bundled fonts, and lucide icons

- **Phase:** 3.5 (2026-12-04) · **Status:** Accepted (owner approved the direction and mockup)
- **Decision:** A token-based design system (`apps/web/src/styles/tokens.css`) with a
  dark-first theme inspired by Linear/Vercel and a matching light theme (`data-theme`), applied
  before first paint. Inter and JetBrains Mono are bundled via `@fontsource-variable`; icons come
  from `lucide-react`. Shared UI components live in `apps/web/src/ui/`. Documented in the
  `frontend-design-system` skill. Branding is isolated in `apps/web/src/brand.tsx` with the
  working name "AI Code Change Reviewer".
- **Reason:** Consistency and speed for future UI; no third-party font/CDN requests (privacy);
  text colours verified ≥ 4.5:1 contrast on every surface in both themes.

## ADR-030: Lazy Shiki syntax highlighting in the browser

- **Phase:** 3.5 (2026-12-04) · **Status:** Accepted (owner approved)
- **Decision:** Shiki core + JavaScript regex engine, loaded on first use; each grammar is its
  own chunk keyed by the detected language. Plain text is shown while loading, for unknown
  languages, on failure, and above 3,000 lines.
- **Reason:** Highlighting is cosmetic; it must never block or slow the core workflow. The
  initial bundle stays small (≈120 KB gzip).

## ADR-031: Opt-in word-level changes in `/api/compare`

- **Phase:** 3.5 (2026-12-04) · **Status:** Accepted (owner approved)
- **Decision:** `CompareRequest.wordDiff?: boolean`. When true, removed/added lines may carry
  `changes: { start, end }[]` (character ranges) computed by the engine with jsdiff's word diff:
  i-th removed line paired with i-th added line in each change run, ranges merged across
  whitespace, rewrites (< 40 % shared text) and lines over 1,000 characters skipped. Omitted, the
  response is unchanged. `wordDiff` is not accepted by `/api/review`.
- **Reason:** Keeps diff logic on the server (web only renders), and keeps every existing client
  and test working unchanged.

## ADR-032: Provider and model reported by `GET /api/health`

- **Phase:** 3.5 (2026-12-04) · **Status:** Accepted (owner required real config, not sample data)
- **Decision:** Health responses include optional `ai: { provider, model, configured }` built
  from server configuration. Never any credential.
- **Reason:** The UI shows the real provider/model and warns when no key is configured, without
  a new endpoint.

## ADR-033: Initial-bundle budget instead of a global chunk-size warning

- **Phase:** 3.5 production cleanup (2026-12-04) · **Status:** Accepted (cleanup approved)
- **Decision:** The web build warns when the JavaScript every visitor downloads (entry chunk
  plus its static imports) exceeds 500 kB, via a small plugin in `apps/web/vite.config.ts`.
  Vite's global `chunkSizeWarningLimit` is raised to 1,000 kB because only lazily loaded syntax
  grammars approach it.
- **Reason:** The C++ grammar is ≈ 780 kB by nature and already loads only for C++ files;
  splitting it would not reduce what a C++ user downloads, and replacing it would degrade
  highlighting. A budget on the initial bundle keeps the warning meaningful.

## ADR-034: Roadmap re-sequenced: full repository analysis is Phase 4

- **Date:** 2026-12-04 · **Status:** Accepted (owner decision)
- **Decision:** Phase 4 is now **Full repository analysis** (next planned, not started). The
  investigation engine moves to Phase 5. The former Phase 5 "Review interface" is recorded as
  delivered by Phases 2, 3, and 3.5. Phases 6–8 are unchanged.
- **Consequence:** Phase 4 must be scoped with the owner before work begins, in particular how
  a repository is provided, because the product so far analyzes only files the user explicitly
  supplies (ADR-023).

## ADR-035: Phase 4 repository discovery runs in the browser (`packages/repo-scan`)

- **Date:** 2026-12-04 · **Status:** Accepted (owner decision D2)
- **Context:** Phase 4 analyzes a local project folder. Sending a whole folder to the API would
  break the "no automatic uploading" requirement, even with the API on the same machine.
- **Decision:** Folder discovery, filtering, and (from Stage 4.3) import parsing run
  in a browser Web Worker (the dependency graph is built from that metadata on the page) using a new framework-free package, `packages/repo-scan`. The server
  never accesses the user's file system; it receives only files the user approved, through the
  existing context contract, and re-validates them. This is an approved change to the earlier
  boundary that all analysis runs in the API; deep analysis of the approved subset stays in
  `review-engine`. Folder permissions are never persisted; the worker is terminated when the
  scan ends, is cancelled or cleared, or the page closes.
- **Supersedes in part:** ADR-023's "no folder access". Explicit picks, drops, and pastes are
  unchanged. Superseded in part by ADR-047 (`.git` may be read for Git history on request).

## ADR-036: Three folder access methods, desktop-focused

- **Date:** 2026-12-04 · **Status:** Accepted (owner decision D1)
- **Decision:** Use `showDirectoryPicker()` (read mode) where available (Chromium), otherwise
  `<input webkitdirectory>`, plus folder drag and drop (`getAsFileSystemHandle()` where
  available, otherwise the entries API). All three feed one `ScanRoot` interface, so rules and
  results are identical. Repository mode is desktop-focused; narrow screens get an
  explanation and keep the manual workflow.
- **Consequences:** Firefox and Safari list every file before filtering (slower on large
  folders); Chrome's folder input shows an "upload" prompt although nothing is uploaded (the
  UI explains this). Full browser support is not claimed until verified manually.

## ADR-037: `.gitignore` via the `ignore` package

- **Date:** 2026-12-04 · **Status:** Accepted (owner decision D4)
- **Decision:** Use `ignore` (MIT, maintained, no dependencies) in `packages/repo-scan` and
  apply nested `.gitignore` files relative to their folders, deeper files last, like Git.
  Default exclusions (secrets, dependencies, build output, `.git`) cannot be undone by
  `.gitignore` negation. Global excludes and `.git/info/exclude` are not read.

## ADR-038: Conservative secret detection, enforced by the API for all context files

- **Date:** 2026-12-04 · **Status:** Accepted (owner decisions D6 and point 1)
- **Decision:** One pattern-based detector in `packages/shared` runs in the browser (feedback)
  and in `contextFileSchema` on the API (the security boundary). Private keys and
  recognizable provider credentials block the file with no override. Less certain matches
  require an explicit per-file confirmation (`acknowledgeSecretWarning: true`). This applies
  to manual and pasted files too, an approved change to Phase 3 behaviour. Contents are
  never modified; findings never contain the matched text.
- **Consequences:** Some false positives need a confirmation; secrets in formats without a
  rule are not found. The UI states that detection cannot find every secret.

## ADR-039: File tree without a virtualization library (measured)

- **Date:** 2026-12-04 · **Status:** Accepted with Stage 4.2 (owner approval 2026-12-05;
  decision D7 said to measure first)
- **Measurements** (Chrome, production build, 10,005-file test project with one 5,000-file
  folder, all 5,000 rows visible): toggle a file, arrow key, or Space ≈ 35 ms (two frames,
  the measurement floor); search with 5,000 matches 90 ms; select all 10,001 files 184 ms;
  expand the 5,000-file folder 300 ms; scan 2.6 s (worker). Before row memoization, every
  interaction took ≈ 700 ms in the dev build; after it, ≈ 50 ms.
- **Decision:** No virtualization library. Rows are memoized with stable handlers, folder
  states are precomputed per selection, and rows use `content-visibility: auto`.
- **Revisit if:** real repositories show slow interactions, or a single folder level is much
  larger than 5,000 files; then use a maintained library (e.g. `@tanstack/react-virtual`),
  with owner approval.

## ADR-040: Lightweight import scanner in `repo-scan` for suggestions

- **Date:** 2026-12-05 · **Status:** Accepted with Stage 4.3 (owner approval 2026-12-07; implements
  owner decision D3)
- **Context:** Suggestions must be computed in the browser for whole folders. The server's
  context builder uses the TypeScript compiler, which `apps/web` may not import and which is
  too heavy for thousands of files in a worker.
- **Decision:** A dependency-free scanner in `packages/repo-scan`: comments and string contents
  are masked, then import patterns are matched (JS/TS: static, type-only, re-export,
  `require`, `import()`, `import = require`; Python: `import`, `from … import`, relative and
  multi-line forms). Resolution uses only the scanned paths. Guesses (path aliases,
  baseUrl-style paths, module roots, sibling Python modules, tests matched by name) are
  `uncertain` with a plain-language note and are never selected automatically. Computed
  import paths are reported, never guessed. Ranking: imported by the change 100, test
  importing it 95, importer 90, type-only import 85, import removed by the change 70,
  name-matched test 60, step two 40–50; uncertain × 0.6; +5 per extra reason (max +15). The
  server re-analyzes whatever is added, with its own parser.
- **Consequences:** No new dependencies; parsing 10,000 files takes < 0.15 s. Not detected:
  tsconfig/bundler aliases (guessed), `package.json` exports and workspace packages
  (treated as packages), Python path configuration, and other languages (only name-matched
  tests are suggested). Detection is never claimed to be complete.

## ADR-041: The scan worker keeps file handles until the folder is released

- **Date:** 2026-12-05 · **Status:** Accepted with Stage 4.3 (owner approval 2026-12-07; changes
  the worker lifetime described in ADR-035)
- **Decision:** After a scan, the worker stays alive holding only file handles (no contents),
  so files the user adds to the review are re-read with `readFile` (refused if their size or
  modification time changed since the scan) and checked again. It is terminated, and
  pending reads fail, when the user clears the folder, selects another, cancels, or leaves
  the page. Nothing is persisted.
- **Alternative rejected:** keeping file contents from the scan (more memory, and stale
  content could be sent).

## ADR-042: Repository mode: a map of related paths, `review-repo-v1`, validated file requests

- **Date:** 2026-12-07 · **Status:** Accepted with Stage 4.4 (implements the approved Phase 4
  plan, owner decisions D8 and point 2; built under the owner's continuous-development directive)
- **Decision:** Review and context requests accept `mode: "repository"` with a `repository` map
  (`packages/shared/src/repository.ts`): the changed file's folder path and up to 200 entries
  of path, role, availability (available / blocked / too long), and up to 4 import relations
  (imported by the change, import removed by the change, imports the change, test of the
  change, test by name, and one step further through `via`), plus how many related files were
  left out. **Never contents, never the full tree.** Its size is the length of its plain-text
  rendering (`renderRepositoryMap`), at most 8,000 characters, and counts with the context
  files inside the 150,000-character budget; the server enforces all of it with the same path
  rules as context files. The browser builds it from the Stage 4.3 suggestions
  (`buildRepositoryMap`), most relevant first, shrinking to the room the related files leave.
- **Prompt:** `review-repo-v1` (new version; `review-v1` and `review-context-v1` unchanged)
  marks every map entry `[shown]`, `[supplied, not shown]`, or `[not supplied]`, treats the map
  as a hint and never as evidence, forbids findings located in unseen files, and lets the model
  ask for up to 5 `[not supplied]` files (`requestedFiles`, each with the question it would
  settle). The server keeps only requests for map entries that were not supplied and can be
  sent, with the map's own path (never the model's), and returns them as
  `summary.requestedFiles`. Results report `scope: "repository"` and `metadata.repository`.
- **Reason:** With only the supplied files, the model cannot tell "no other callers exist"
  from "other callers were not supplied". The map gives it the project's shape at a small,
  bounded cost, and turns vague gaps into specific, checkable file requests instead of guesses.
- **Consequences:** Paths of related files leave the browser when the map is on (default on,
  visible, previewable, one switch to turn off; the privacy text says so). The map is
  syntactic (ADR-040) and can miss relationships; limitations say so.

## ADR-043: "Add requested files and review again" is one explicit click

- **Date:** 2026-12-07 · **Status:** Accepted with Stage 4.4
- **Decision:** When a repository-mode review returns `requestedFiles`, the review panel offers
  **Add this file / these N files and review again**. One click re-reads the files from the
  selected folder (same change detection and checks as Stage 4.3), adds them to Related files,
  and sends one new review. It stops before reviewing, and says why, when any file could not
  be added, needs a possible-secret confirmation, or the folder is no longer selected. There is
  no automatic follow-up review.
- **Reason:** Every review spends money and sends code, so it stays an explicit user action
  (project rule: never run AI calls automatically); the button label names the cost-bearing step.

## ADR-044: Playwright end-to-end tests in Chromium, Firefox, and WebKit

- **Date:** 2026-12-07 · **Status:** Accepted with Stage 4.5 (owner directive to test
  end to end and across browsers independently)
- **Decision:** Add `@playwright/test` as a root dev dependency with an `e2e/` suite
  (`pnpm e2e`) and large-repository measurements (`pnpm e2e:perf`). Tests run the production
  web build (`vite preview`) and a local API started with **no AI provider** (repository-root
  working directory, keys blanked); `/api/review` is always answered inside the browser, so no
  test can make a paid call. Folders come from a temporary directory through the folder input,
  which is what Firefox and Safari use. Not part of `pnpm check` (it needs downloaded browser
  engines, ≈ 1 GB in the Playwright cache, and takes longer); run it before finishing any stage
  that touches the web app.
- **Reason:** jsdom cannot exercise real workers, file inputs, layout, or other engines.
- **Limits:** Playwright's WebKit is Safari's engine but not Safari; it does not deliver hidden
  files to a folder input. Native folder dialogs and Finder drag and drop are not automatable
  and stay manual checks.

## ADR-045: Project folder mode is lazy-loaded

- **Date:** 2026-12-07 · **Status:** Accepted with Stage 4.5
- **Decision:** `FolderPanel` (tree, suggestions, map card) is loaded with `React.lazy` when
  the user first opens project folder mode, and the analysis code (graph, suggestions, map,
  re-reads) with a dynamic import when a scan starts, in parallel with the scan.
- **Reason:** Most visitors never select a folder; the initial bundle was 480 of 500 kB after
  Stage 4.4. It is ≈ 421 kB after this change (ADR-033 budget unchanged).

## ADR-046: Phase 5 investigation: one finding, one AI call, on the user's click

- **Date:** 2026-12-07 · **Status:** Accepted (owner decisions: per-finding button; live
  checks only through the Gemini free tier)
- **Decision:** `POST /api/investigate` takes the review request that produced a finding and
  the finding, and runs one AI call with the new `investigate-v1` prompt: the finding is an
  untrusted hypothesis; the model must try to confirm it and equally to refute it, and quote
  the decisive code. Verdicts: confirmed / refuted / inconclusive. The server checks every
  quote like finding evidence (`createCitationVerifier`), keeps at most 6, and shows a
  verdict only if a verified quote supports it, otherwise "inconclusive" (the model's own
  verdict is kept in `metadata.modelVerdict`). In repository mode the model may request map
  files, validated as in reviews; **Add … and investigate again** follows ADR-043. The
  review's failure policy is shared (`callStructured`: time budget, one retry on unreadable
  output, error mapping), and so are the HTTP error codes.
- **Rejected for now:** an automatic verification pass after every review (twice the cost and
  an AI call without a click) and a multi-round agent loop (cost, complexity).
- **UI:** an Investigation section in each expanded finding; the verdict also appears in the
  finding header; refuted findings are struck through but kept; Copy as Markdown includes
  the investigation.

## ADR-047: Phase 6 reads local Git history in the browser, read-only

- **Date:** 2026-12-07 · **Status:** Accepted (owner decision: the browser reads `.git`;
  isomorphic-git approved)
- **Decision:** When the selected project folder contains a `.git` folder, the folder panel
  offers **Read Git history**. Only on that click, the scan worker loads a separate chunk
  with `isomorphic-git` (MIT) and the `buffer` polyfill it needs in browsers, and reads Git
  data read-only through `createGitFs`: an adapter that can see only `.git/**` and the files
  the scan found analyzable (every other path does not exist for it; every write fails with
  `EROFS`). The user picks two versions (HEAD, branches, tags, the 20 latest commits, or the
  working folder), sees the changed analyzable files, and loads one file's two versions into
  Step 1. Comparing against the working folder hashes analyzable files (SHA-1, Web Crypto);
  excluded paths in history are compared by object id only and counted, never read; files
  with credentials are never loaded. The server still never touches the file system.
- **Exception recorded:** `.git` stays a default exclusion for scanning and is never sent as
  context; it is read only for Git data, only after the user's click (supersedes in part
  ADR-035's and ADR-037's "never read .git").
- **Limits:** 300 MB of packed objects (packfiles are read into memory), 2,000 listed
  changes, 512 KB per file version, Git worktrees/submodules (a `.git` file) not supported.
  Drag and drop without handles skips `.git`; Playwright's WebKit does not deliver hidden
  folders to a folder input (real Safari unverified).
- **Bundle:** workers are built as ES modules (`worker.format: 'es'`) and the Git code is a
  separate ≈ 178 kB worker chunk; the scan worker stays ≈ 134 kB and the initial bundle is
  unchanged.

## ADR-048: Phase 7 GitHub pull requests: browser-only, read-only, optional token in memory

- **Date:** 2026-12-07 · **Status:** Accepted (owner decision)
- **Decision:** A **GitHub PR** button in Step 1 opens a lazily loaded panel. The user pastes
  a pull request URL; the browser calls `api.github.com` directly (CORS), with
  `credentials: 'omit'`, and validates every response with Zod. Public repositories need no
  login. For private ones the user may paste a fine-grained read-only token (Pull requests +
  Contents: read), held only in the panel's state, sent only to api.github.com, and gone when
  the panel closes or the page unloads. The user loads one changed file's base and head
  versions into Step 1 and may add the other changed files (head versions) as related files.
  Excluded paths are never fetched; credentials block a file; 512 KB per version; 300 files.
- **Why not server-side or OAuth:** keeps the owner's rules (no mandatory GitHub/OAuth, no
  accounts, our server never handles GitHub credentials or data) and needs no hosting.
- **Consequences:** unauthenticated requests are limited by GitHub (60 per hour per IP); the
  panel shows what is left. GitHub Enterprise hosts are not supported. Writing to GitHub
  (comments, reviews) is out of scope (read-only).

## ADR-049: Verdicts need shown facts; review prompts v2 reject hypotheticals (Stage 8.2)

- **Date:** 2026-12-08 · **Status:** Accepted (owner-approved priority after Phase 8.1)
- **Context:** Phase 8.1 found one false positive, and `investigate-v1` confirmed it: its only
  quote was real, but the failure rested on an unshown assumption (`docs/EVALUATION.md`).
- **Decision:** `investigate-v2` requires step-by-step reasoning, each step "shown" (with a
  quote) or "assumed". The server accepts "confirmed"/"refuted" only with a verified quote on
  that side **and** every step shown and backed by a verified quote; any assumed, unbacked, or
  malformed step, or no reasoning, makes the verdict "inconclusive", with the reason and the
  assumption shown to the user (`metadata.modelVerdict` keeps the model's verdict). Review
  prompts `review-v2`, `review-context-v2`, and `review-repo-v2` are the released v1 texts
  plus one rule against hypotheticals about unshown values. All v1 prompts stay importable;
  `investigate-v1` keeps the Phase 5 rule for comparison.
- **Consequences:** more "inconclusive" answers when the code shown cannot settle a finding,
  by design; the evaluation shows no loss of recall on real bugs (11/11) and no false alarms
  on the clean cases (0/6) with the free-tier model.

## ADR-050: Multi-file review: one AI request, shared size budget (Stage 8.3)

- **Date:** 2026-12-08 · **Status:** Accepted (owner decision)
- **Decision:** A review request may carry `additionalChanges` (up to 4 more files, so 5
  changed files in all), each with a valid path and the existing per-version limits (60,000
  characters / 2,000 lines). All changed versions, related files, and the repository map share
  `REVIEW_LIMITS.maxTotalChars` = 270,000 characters, which equals the largest single-file
  review (2 × 60,000 + 150,000): no limit was raised. The engine diffs every file (unchanged
  ones are not sent), prepares related files once per changed file and merges the results
  (`prepareMultiContext`: a related file is shown if it relates to any change; full if any
  change needs it in full, otherwise the union of excerpts), and sends one `review-multi-v1`
  request (the context rules plus the Stage 8.2 hypotheticals rule; locations name the changed
  file by path). Findings are validated per file (`changedFiles` in `normalizeFindings`); a
  finding spanning changed files is `cross_file`. Results list every file in
  `metadata.changes`. Check context uses the same merged preparation.
- **UI:** files are picked from the Git history or GitHub pull request panels ("Review N files
  together"); the first fills Step 1 and the others appear as "Reviewed together" chips
  (removable). Compare diffs every file (free), the diff pane gets one tab per file with its
  finding count, and jumping to a finding switches to its file.
- **Evaluation (Stage 8.5):** 3/3 cross-file bugs found with the right files, full cross-file
  traces, and verified evidence; 0 false alarms on 2 correct multi-file changes (free tier).
- **Consequences:** one AI call per multi-file review. Changed-declaration analysis in the
  context summary is shown for the first file only. Hand-typed changes stay single-file.

## ADR-051: Optional security-focused review (Stage 8.4)

- **Date:** 2026-12-08 · **Status:** Accepted (owner-prioritized after multi-file review)
- **Decision:** A review request may carry `focus: "security"`. The engine adds one rule
  (`prompts/security-focus.ts`) before the severity section of whichever prompt applies
  (single file, related files, repository map, or several changed files); the prompt version is
  `<base>+security-v1`, so results stay traceable and the base prompts are unchanged. The rule
  limits the review to security defects, requires each finding to name the untrusted source,
  the sensitive sink, and the path between them in shown code, treats request-handler inputs as
  attacker-controlled, and asks for confidence medium or a missingContext question when only
  unshown code makes the input untrusted. Results carry `metadata.focus`, and limitations say
  that other bugs were not looked for. The same validation (evidence, locations) applies.
- **UI:** a "Review focus: General / Security" control in the AI review panel; the ready state
  describes what each focus checks; results show a "Security focus" badge; changing the focus
  after a review asks to review again.
- **Evaluation (Stage 8.5):** 7 of 10 security cases measured live: 6/6 vulnerabilities found
  (injection, path traversal, XSS, inverted admin check, logged API key, `eval` of input), each
  naming source and sink, with the security category and verified evidence; no false alarm on
  the harmless case measured; the remaining three cases later completed (7/7 vulnerabilities,
  0/3 false alarms in total). The evaluation set gained
  security cases (path traversal, XSS, and a parameterized-query refactor as bait) and the
  runner a `--focus security` option for later runs.

## ADR-052: Evidence is verified at the cited lines, and must be specific (Stage 8.6)

- **Date:** 2026-12-08 · **Status:** Accepted (engineering decision from the Phase 8.5
  assessment)
- **Context:** A quote counted as verified if it appeared anywhere in the shown file (for the
  changed file, in either version), whatever lines the location named, and quotes such as `}`
  always matched. Since ADR-049, investigation verdicts depend on verified quotes.
- **Decision:** When a location has exact lines, its quote must be found within those lines
  (± 2) of the cited version or file, and in code that was shown. Quotes with fewer than 8
  non-space characters are never verified. Without exact lines, the old rule applies. The same
  check covers findings, related locations, and investigation quotes (`createCitationVerifier`).
  Unverified quotes keep their warning in the UI, now worded "could not be matched at the cited
  lines (or is too short to check)".
- **Consequences:** Misplaced or generic quotes are flagged, and an investigation verdict that
  rests on one becomes inconclusive. All 10 recorded live answers still verify.

## ADR-053: Automated accessibility audit with axe-core (Stage 8.7)

- **Date:** 2026-12-08 · **Status:** Accepted (engineering decision; the owner asked for
  independent accessibility checks)
- **Decision:** `e2e/accessibility.spec.ts` runs axe-core (`@axe-core/playwright`, MPL-2.0,
  test-only dev dependency, never shipped) with the WCAG 2.1 A/AA rules on the start screen, a
  review with an expanded finding and its investigation, project folder mode with suggestions
  and the repository map, the GitHub panel, and phone width, in both themes, in Chromium,
  Firefox, and WebKit. It audits from the top of the page after the theme change has settled.
- **Found and fixed:** colour contrast below 4.5:1 in four places: steps not yet reachable
  (dimmed with opacity; now dimmed by colour), the light theme's tertiary text on tinted
  surfaces (`--text-3` `#636b7e` → `#5a6274`), and purple syntax tokens on added/removed diff
  lines in the light theme (diff tints 0.08/0.07 → 0.06/0.05 alpha). No other WCAG A/AA rule was
  violated.
- **Stage 8.11 addition (2026-12-08):** the audit also covers the changed-code secret notice
  (ADR-054) blocked, unconfirmed, and confirmed, keyboard-only confirmation and review (Space,
  Enter), and phone width without horizontal scrolling. It found one more contrast failure:
  syntax colours inside word-level change highlights in the light theme (down to 2.9:1). Changed
  words now use the body text colour there; the highlight still marks the change.
- **Stage 8.12 (2026-12-08): Firefox crash isolated, audits widened.** Rule-by-rule isolation
  showed that Playwright's Firefox (1.65.2, latest; axe-core 4.14.1, latest) crashes its
  content process in exactly five rules (`aria-allowed-attr`, `aria-conditional-attr`,
  `aria-prohibited-attr`, `nested-interactive`, `label-content-name-mismatch`), and only once
  the page has been interacted with; our markup is not the cause (the same pages pass these
  rules in Chromium and WebKit, and removing the panel under test does not stop the crash).
  Firefox now runs every other rule on every audited page instead of skipping whole pages; the
  five rules run in Chromium and WebKit. Best-practice rules were added (Chromium, WebKit) and
  found two real problems, both fixed: no level-one heading (the product name in the top bar is
  now the `h1`, and keeps its accessible name below 360 px where only the short name is shown),
  and finding titles that skipped a heading level (each finding toggle is now inside an `h3`).
  A theme-transition race in the audit itself was fixed (it waited after switching to light but
  not after switching back).

## ADR-054: Changed code follows the secret rules of related files (Stage 8.10)

- **Date:** 2026-12-08 · **Status:** Accepted (owner decision: "same rules as related files")
- **Context:** ADR-038 enforced secret detection on related files only; pasted Version A/B and
  additional changed files reached the AI provider without any check.
- **Decision:** `reviewRequestSchema` (and so `/api/review`, `/api/investigate`,
  `/api/context/prepare`) checks both versions of every changed file with the shared detector.
  Recognizable credentials block the request with no override (replace them, e.g. with a
  placeholder; a change that removes a leaked key can then be reviewed). Possible secrets need
  `acknowledgeSecretWarning: true` on that changed file. The browser shows the findings before
  the click (`ChangeSecretsNotice`) and asks for the confirmation, which a new comparison resets.
  Messages name file, version, and line, never the matched text.
- **Consequences:** Some false positives need a click; formats without a rule are still missed.
  All 37 evaluation cases still pass.

## ADR-055: Security patches for transitive dev dependencies via pnpm overrides

- **Date:** 2026-12-08 · **Status:** Accepted (engineering decision, Stage 8.12)
- **Context:** `pnpm audit` reported `cross-spawn` (1 critical, 2 high; Windows command
  injection) and `minimatch` (low), both only through ESLint: dev tooling, never shipped or
  reachable from the app.
- **Decision:** `overrides` in `pnpm-workspace.yaml` pin the patched ranges
  (`cross-spawn ^7.1.1`, `minimatch ^11.0.10`). `pnpm audit` reports no known vulnerabilities.
- **Consequences:** Remove the overrides once ESLint depends on patched versions itself; run
  `pnpm audit` before each release.

## ADR-056: The API answers only requests addressed to a loopback host (Stage 9.1)

- **Date:** 2026-12-09 · **Status:** Accepted (security fix from the project audit)
- **Context:** The API listens on `127.0.0.1` and has no CORS, so other websites cannot read
  its responses, and non-JSON requests are refused (415), so cross-site form posts cannot reach
  it. But it did not check the `Host` header: with DNS rebinding, a page on another domain can
  point that domain at `127.0.0.1` and use the API as if same-origin (spending the AI quota).
- **Decision:** An `onRequest` hook (`apps/api/src/host-check.ts`) refuses any request whose
  `Host` is not `localhost`, `127.0.0.1`, `[::1]`, or the configured `HOST` with
  `403 HOST_NOT_ALLOWED`, before any route runs. The Vite dev and preview proxies already send
  `Host: 127.0.0.1:<port>` (`changeOrigin`).
- **Consequences:** Reaching the API under another host name requires setting `HOST`. A hosted
  deployment would replace this with the reverse proxy's host rules (`docs/RELEASE_READINESS.md`).

## ADR-057: Bring Your Own Key through the existing server, never stored (Stage 10.1)

- **Date:** 2026-12-09 · **Status:** Accepted (owner decision: public release, users bring
  their own AI keys and pay their provider directly)
- **Options considered:**
  - _Browser calls the provider directly._ Keeps the key off our server, but the review
    engine (prompts, the retry policy, evidence verification, secret enforcement, limits) would
    have to move into the browser, where none of it is enforceable, and it depends on each
    provider allowing browser calls (CORS). Rejected: it would weaken the guarantees the
    product is built on.
  - _Server keeps the user's key (accounts, database)._ Rejected: storing third-party keys is
    the largest liability we could take on, and the owner ruled out unnecessary accounts.
  - _Chosen: the key rides along with each AI request._ The browser keeps it in memory; each
    `/api/review`, `/api/investigate`, and `/api/provider/check` request carries it in
    `x-ai-api-key` (plus `x-ai-provider`, `x-ai-model`), never in a URL or body. The server
    builds a provider for that request only and drops it afterwards.
- **Decision:** `AI_KEY_SOURCE=user` turns this on (`server`, the default, keeps the local,
  server-key mode and the evaluation runner). In user mode the server refuses to start if
  `ANTHROPIC_API_KEY` or `GEMINI_API_KEY` is set, so the operator never pays by accident. Key
  headers are validated (format only, never echoed); errors say "your API key" and are `401`.
  `POST /api/provider/check` lists the models a key can use (free with both providers), which
  is how a key is checked. Logs never contain request headers, and the key header is redacted
  in case a future log line includes them. The Anthropic SDK reads no environment credential
  when a key is passed, so a server variable can never stand in for a user's key (tested).
- **Consequences:** Keys cross our server in memory, protected by HTTPS; a compromised server
  could see keys in transit, which the privacy page states. Users re-enter the key after a
  reload (no storage). Tests run the whole path against a local fake provider and prove the key
  reaches only the provider, in a header, and never a response, error, log, or another request.

## ADR-058: One-origin public hosting with a strict CSP and in-memory abuse limits (Stage 10.3)

- **Date:** 2026-12-09 · **Status:** Accepted (engineering decision for the owner's public
  release; the hosting provider is still the owner's choice)
- **Decision:**
  - **One service, one origin.** With `WEB_DIST_DIR`, the API serves the built web app
    (`@fastify/static`, MIT, Fastify's official plugin: path-traversal safe, no dotfiles, no
    listings). No CORS is needed or enabled. TLS is terminated by the host or a reverse proxy;
    `TRUST_PROXY=true` makes client IPs and `https` come from `X-Forwarded-*` (only then, so the
    header cannot be spoofed to dodge limits).
  - **Headers on every response:** a Content Security Policy built at start-up from the built
    page (`default-src 'self'`; the theme script allowed by hash; `connect-src` adds only
    `https://api.github.com`; `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'none'`),
    `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, COOP/CORP same-origin, a
    restrictive `Permissions-Policy`, HSTS over HTTPS, and `Cache-Control: no-store` on every
    API response (they contain code and results). Hashed assets are cached immutably.
  - **Strict CSP without exceptions.** Production end-to-end tests found two violations, fixed
    at the source: Vite inlined a font as a `data:` URI (fonts are no longer inlined), and Zod 4
    probes `new Function` at start-up (`z.config({ jitless: true })` in every entry point).
    Scanning, Git (in its worker), highlighting, and GitHub loading run with zero violations.
  - **Abuse limits without new infrastructure:** fixed one-minute windows per client IP
    (`RATE_LIMIT_PER_MINUTE`, default 300; AI routes `RATE_LIMIT_AI_PER_MINUTE`, default 20), a
    cap on AI calls in flight (`MAX_CONCURRENT_AI`, default 8, freed when a client disconnects),
    `429`/`503` with `Retry-After`, bounded memory, a whole-request timeout (AI budget + 60 s),
    and the existing body caps. In memory, because one instance is the intended deployment.
- **Why no accounts (superseded by ADR-059 and ADR-060):** with Bring Your Own Key (ADR-057)
  nobody can spend our AI budget; what a stranger can spend is CPU and bandwidth, which these
  limits bound. Accounts would add stored personal data and a database for no protection the
  limits do not already give. The owner later chose accounts for the public release; they live
  in Firebase, so DiffGuard still stores no personal data or database.
- **Consequences:** More than one instance needs a shared limiter (for example at the proxy or
  a Redis store) — documented in `docs/DEPLOYMENT.md`. Users behind one NAT share a limit.
  Serverless hosting (ADR-062) changed this: see ADR-061. COOP is now
  `same-origin-allow-popups` for Google sign-in (ADR-060).

## ADR-059: Public landing page, accounts in the browser, local mode (Phase 11.1)

- **Date:** 2026-12-10 · **Status:** Accepted (owner decisions: product name DiffGuard, Vercel
  on a `vercel.app` domain, Firebase Authentication, a public landing page and a protected app)
- **Decision:**
  - **Pages:** `/` is a public landing page; the reviewer moves to `/app`; `/login`, `/signup`,
    `/reset-password`, and `/verify-email` are account pages. A 60-line History API router
    (`apps/web/src/router.tsx`) replaces a routing library for five fixed paths. The list of
    client-side paths is shared (`WEB_APP_PATHS`) so hosts serve the app for them.
  - **Lazy loading:** the landing page is the only eager code. Account pages, the Firebase SDK
    (about 100 kB), and the reviewer are separate chunks, so the public page stays light.
  - **Firebase client SDK only** behind an `AuthService` interface (`auth/types.ts`), with a
    fake for tests. Email and password with verification, Google by pop-up (redirect sign-in
    breaks on browsers that partition third-party storage when the auth domain differs from
    the site), password reset, log out, and account deletion after re-authentication
    (password, or Google again). `/app` needs a verified email; the guard is for navigation
    only, the API enforces it (ADR-060). "next" redirects accept same-site paths only.
  - **Privacy in the browser:** logging out and deleting the account clear the in-memory AI key.
    Firebase keeps its session in the browser's storage (the SDK's default persistence).
  - **Local mode:** without `VITE_FIREBASE_*`, there are no accounts and `/app` opens directly,
    so local development, the existing tests, and the evaluation runner work unchanged. A
    partial configuration is an error, not local mode.
  - **Product name:** `brand.tsx` now says DiffGuard (the working name is retired); package
    names keep the `@ai-code-reviewer/*` scope.
- **Consequences:** The reviewer's code is unchanged apart from an account slot in the top bar.
  A user who never signs up can still read the landing and privacy pages.

## ADR-060: The API verifies Firebase ID tokens itself, with `jose` (Phase 11.2)

- **Date:** 2026-12-10 · **Status:** Accepted
- **Options considered:**
  - _`firebase-admin` `verifyIdToken`._ Works with only a project ID, but it is a large
    dependency (Google Cloud clients) for one function, and revocation checks need a service
    account anyway.
  - _Chosen: `jose` (MIT, no dependencies)._ Firebase documents the checks: RS256 signature
    against Google's public keys
    (`https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com`,
    cached and rotated by `jose`), issuer `https://securetoken.google.com/<project>`, audience
    `<project>`, expiry, issued-at, a non-empty `sub` of at most 128 characters (the user ID), and
    `auth_time` not in the future; 30 s clock tolerance.
- **Decision:**
  - Every `/api/*` route except `GET /api/health` needs `Authorization: Bearer <ID token>`,
    unknown API paths included. Missing: `401 AUTH_REQUIRED`; invalid or expired:
    `401 INVALID_TOKEN`; unverified email: `403 EMAIL_NOT_VERIFIED`. The browser retries once
    with a fresh token on the last two.
  - The user ID is `request.user.uid`, taken from the verified token only; nothing the browser
    sends (headers, bodies) can set it. The server stores nothing per user, so there is no
    other user's data to reach; the ID is used only for rate limits (ADR-061).
  - Tokens are credentials: the `Authorization` header is redacted from logs, verification
    failures are logged at debug level without the token, and responses never echo it.
  - **Emulator:** with `FIREBASE_AUTH_EMULATOR_HOST`, unsigned emulator tokens are accepted
    (every claim except the signature is still checked). Refused on Vercel and requires a
    project ID. The CSP then also allows the emulator, which must be on this machine.
  - **CSP for Firebase:** `script-src https://apis.google.com` (the pop-up helper),
    `connect-src https://identitytoolkit.googleapis.com https://securetoken.googleapis.com`,
    `frame-src` the auth domain; COOP `same-origin-allow-popups`.
  - **No accounts configured** (no `FIREBASE_PROJECT_ID`): no checks, for local development;
    the server logs a warning. Vercel requires a project ID.
- **Consequences:** No service account or Admin credential exists anywhere. Revocation is not
  checked: a deleted or disabled account's token works until it expires (at most an hour),
  stated on the privacy page. Tests sign tokens with a local key (no network) and run the
  whole flow against the Firebase Auth Emulator (`pnpm e2e:auth`).

## ADR-061: Per-user AI limits with a pluggable store; Upstash optional (Phase 11.3)

- **Date:** 2026-12-10 · **Status:** Accepted (no paid service; a shared store is the owner's
  choice)
- **Problem:** ADR-058's limits live in one process. On Vercel many instances serve one
  deployment, each with its own counters, so limits are per instance.
- **Decision:**
  - **Per-IP flood guard** (all requests, per minute) stays in memory and runs before token
    verification, so floods never reach it. Per instance on Vercel: a cheap first line.
  - **AI requests per verified user**, per minute (`RATE_LIMIT_AI_PER_MINUTE`, 20) and per UTC
    day (`RATE_LIMIT_AI_PER_DAY`, 200, `429 DAILY_LIMIT_REACHED`), counted in a
    `RateLimitStore`: in memory by default, or **Upstash Redis over its REST API** when
    `UPSTASH_REDIS_REST_URL` and `_TOKEN` are set (plain `fetch`, no SDK; one `INCR` +
    `PEXPIRE` pipeline per window). Keys hold a truncated SHA-256 of the user ID, never the ID.
    If the store fails, counting falls back to memory and a warning is logged once a minute:
    availability over exactness. Without accounts the key is the client IP (hashed).
  - **AI calls in flight** stay capped per instance: that limit protects the instance's memory.
- **Why Upstash and not something else:** it is the only common option usable from a function
  over HTTP with a free tier, needs no long-lived connection, and is replaceable behind the
  interface. Vercel KV is Upstash. Not enabling it is a valid choice: Vercel reuses warm
  instances, accounts need a verified email, and users pay for their own AI calls, so the
  in-memory limits still bound abuse of our compute.
- **Consequences:** Exact limits across instances need the owner to create an Upstash database
  (free tier). Without it, a determined user spread over many instances gets more than the
  nominal limit.

## ADR-062: Vercel through the Build Output API, one function for the API (Phase 11.4)

- **Date:** 2026-12-10 · **Status:** Accepted (owner decision: Vercel, `vercel.app` domain, no
  Docker)
- **Options considered:**
  - _Zero-config (`api/` directory, `vercel.json` rewrites)._ Vercel compiles functions with
    its own bundler from the package `exports`; whether the workspace packages are built first,
    and how the TypeScript source condition (ADR-005) is handled, is outside our control and
    cannot be reproduced locally without a Vercel account.
  - _Chosen: our build writes `.vercel/output` (Build Output API v3)._ esbuild bundles
    `apps/api/src/vercel.ts` and the workspace packages from source into one ES module;
    `config.json` holds the routes and headers. Everything is decided in the repository and
    can be built, served (`scripts/vercel-preview.mjs`), and smoke-tested locally and in CI.
- **Decision:**
  - One Node.js 24 function serves every `/api/*` path (`maxDuration` 300 s, Hobby's limit);
    a route rewrites `/api/<path>` to it with the original path in a `__route` parameter, which
    the handler restores, so it works whichever URL Vercel passes. Fastify is built once per
    instance (`app.server.emit('request', …)`).
  - Static web app with immutable caching for hashed assets; client-side pages serve
    `index.html`; other paths get it with status 404 (the app's "not found" page).
  - Security headers and the CSP from `apps/api/src/hosting.ts`, computed at build time;
    HSTS always (Vercel is HTTPS only). No CORS headers: one origin.
  - On Vercel the host check (ADR-056) is off (Vercel routes only this deployment's domains),
    `X-Forwarded-For` is trusted, user keys are the default, and the configuration refuses a
    missing project ID, an emulator, a server key, or an AI budget over 270 s.
  - The bundle includes the TypeScript compiler (the context builder parses code): 5.8 MB
    minified, far under Vercel's 250 MB function limit.
- **Consequences:** `vercel.json` stays minimal (install and build commands). Local
  development and the self-hosted server are unchanged. The Dockerfile remains as a
  no-accounts self-hosting reference; it is not part of the Vercel deployment.

## ADR-063: Ten Bring Your Own Key providers; one adapter for the OpenAI-compatible protocol

- **Date:** 2026-12-14 · **Status:** Accepted (owner direction: a multi-provider public
  launch with OpenAI, Anthropic, Gemini, OpenRouter, DeepSeek, xAI, Mistral, Groq, Together AI,
  and Fireworks AI; Ollama only if it fits cleanly)
- **Options considered:**
  - _A vendor SDK per provider._ Eight more dependencies with their own retry and timeout
    behaviour, all doing the same HTTP call.
  - _One "generic OpenAI" adapter for everyone._ Hides real differences: OpenAI, xAI, Mistral,
    and OpenRouter accept a strict JSON schema; Together AI and Fireworks AI accept JSON mode with
    a schema; DeepSeek and Groq only guarantee JSON. Model lists differ in shape and filters.
  - _Chosen: one plain-`fetch` Chat Completions adapter configured per provider._ Each provider
    has a catalog entry (`apps/api/src/providers/catalog.ts`) recording, from its documentation:
    base URL, structured-output mode, token parameter (`max_completion_tokens` for OpenAI),
    output cap, extra body fields (OpenRouter `require_parameters`), how the key is proved, and
    which listed models can answer a chat request with JSON. Anthropic and Gemini keep their
    dedicated adapters.
- **Decision:**
  - `USER_PROVIDERS` grows to ten. The request contract is unchanged: provider, key, and model
    travel in the `x-ai-*` headers only. Model IDs may contain `/` (OpenRouter, Together,
    Fireworks); each segment must start with a letter or digit, so `..` is impossible.
  - Providers other than Gemini and Anthropic have no server default model: a request without a
    model is refused (`INVALID_MODEL`) instead of guessing an ID that may be retired.
  - In JSON-mode providers the schema is appended to the system prompt as an `<output_format>`
    block. This is transport, not a prompt version change: the review and investigation
    instructions are untouched, and every answer is still validated by the engine.
  - New provider error kind `quota` → `PROVIDER_QUOTA_EXCEEDED` (402 with user keys), so an
    empty balance is not reported as a wrong key.
  - Model discovery is live; up to 400 models are returned (OpenRouter lists hundreds), the UI
    filters long lists, and a hand-typed model ID is allowed without claiming it works.
  - The browser keeps at most one key per provider, in tab memory only, with one active; users
    switch providers without re-entering keys. Sign-out, account deletion, and reload forget
    all of them.
  - Ollama is not implemented: the server, not the browser, calls providers, so a hosted
    server cannot reach a user's `localhost`, and accepting user-supplied endpoints would allow
    server-side request forgery (`docs/PROVIDERS.md`).
- **Consequences:** No new dependencies. Server-key mode (`AI_KEY_SOURCE=server`) still supports
  only Anthropic and Gemini. Each new provider has a `*_BASE_URL` override for tests and
  proxies. Adapters are verified against documentation and mocked responses only; live checks
  with real accounts are a manual, owner-approved step.

## Phase 4 limits (owner decisions D5, D7, D8, point 2)

Recorded for reference; implemented in later stages. Review limits stay at 20 files and
150,000 characters (revisit after performance testing and Gemini reliability/cost). The
repository map holds at most 200 paths and 8,000 characters and counts inside the 150,000
budget. File-tree virtualization only if measurements require it, using a maintained library.
Only relevant paths and dependency relationships are sent, never the full tree.

---

## Open questions (not yet decided)

These are recorded so they aren't forgotten. They are **not** decisions.

- **Review quality evaluation:** how to measure finding precision and recall (an eval set of
  known-buggy changes) before tuning prompts or models. Running it costs money and needs owner
  approval.
- **Context quality on real code:** whether excerpt sizes (±15 lines) and exclusion of unlinked
  files help or hurt review quality should be measured with the same eval set.
- **Shared rate-limit store:** whether to create the optional Upstash database (ADR-061).
- **Large-file handling:** current limits (one changed file; 60k chars / 2k lines per version
  for review; related files 20 / 50k / 150k; highlighting off above 3,000 lines; expanded
  regions render in full) may need raising or virtualized rendering for real repositories.
