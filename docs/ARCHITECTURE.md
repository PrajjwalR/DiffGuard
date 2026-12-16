# Architecture

This document has two parts. **Current architecture** describes what exists in the repository
today. **Planned architecture** describes agreed direction that has _not_ been built. Keep the two
separate. Move items from planned to current only when they are implemented.

Decision rationale lives in [DECISIONS.md](./DECISIONS.md).

---

## Current architecture (Phase 10: public release with Bring Your Own Key)

```
┌──────────────────────────┐      /api/*       ┌─────────────────────────────────┐
│ apps/web                 │  (Vite dev proxy) │ apps/api                        │
│ React + Vite             │ ────────────────▶ │ Fastify REST                    │
│ - CompareForm, DiffView  │                   │ - routes: health, compare,      │
│ - context/ContextPanel   │ ◀──────────────── │   context/prepare, review       │
│ - review/ReviewPanel     │   JSON            │ - validation.ts, errors.ts      │
│ - hooks: useCompare,     │                   │ - config.ts (AI settings)       │
│   useContextCheck,       │                   │ - providers/anthropic.ts ───────┼──▶ Anthropic API
│   useReview              │                   │ - providers/gemini.ts ──────────┼──▶ Gemini API
│                          │                   │ - providers/openai-compatible ──┼──▶ 8 Chat Completions APIs
│ - context/context-files  │                   └───────┬────────────────┬────────┘
│   (reads picked files)   │                           │ calls          │
└────────────┬─────────────┘                           ▼                │
             │              ┌───────────────────────────────────────┐   │
             │              │ packages/review-engine                │   │
             │              │ computeDiff()       (jsdiff)          │   │
             │              │ prepareContext()    (TS parser, py    │   │
             │              │   patterns; no AI, no file system)    │   │
             │              │ reviewChange()  ──▶ AiProvider (iface)│   │
             │              │ prompts/review-v1, -context-v1,       │   │
             │              │   -repo-v1; repository.ts (map)       │   │
             │              │ normalizeFindings                     │   │
             │              │ no Fastify / React / vendor SDK deps  │   │
             │              └───────────────────┬───────────────────┘   │
             │ schemas + types                  │ types                 │ schemas + types
             ▼                                  ▼                       ▼
        ┌──────────────────────────────────────────────────────────────────────┐
        │ packages/shared: Zod schemas + types (compare, context, review),     │
        │ limits, path rules, language detection                               │
        └──────────────────────────────────────────────────────────────────────┘
```

`apps/web` → `review-engine` imports are **forbidden by ESLint** (`no-restricted-imports`).

Phase 4 adds a browser-only package (Stage 4.1):

```
 user picks / drops a folder (browser dialog)
        │ directory handle or File list (never a disk path)
        ▼
 apps/web  repo/folder-access.ts ──▶ Web Worker repo/scan.worker.ts
                                          │ uses
                                          ▼
                                packages/repo-scan  (rules, .gitignore, limits,
                                   scanFolder, secret flags, imports)
                                          │ metadata only (paths, sizes, findings, resolved imports)
                                          ▼
 hooks/useProjectFolder.ts  dependency graph + suggestions + repository map (in the browser)
 components/repo/FolderPanel.tsx  tree, suggestions list, map card, selection
        │ user clicks "Add N files to the review" → worker re-reads only those files
        ▼
 Related files (existing ContextFileEntry list) ──▶ POST /api/review on "Review with AI"
                                                     (existing context contract, re-validated)
```

### Repository scanning: `packages/repo-scan` (Stage 4.1)

Runs only in the browser (DOM types, no Node, React, or AI code). The server never accesses the
user's file system (ADR-035).

- `sources.ts`: one `ScanRoot` interface over the three folder methods (ADR-036):
  `fromDirectoryHandle` (File System Access API; folders listed lazily), `fromPathList`
  (`<input webkitdirectory>`, which the browser lists in full up front), and
  `collectDroppedFiles` (entries API; skips excluded folders while walking, reads 100-entry
  batches until empty). Types are structural so tests use fakes.
- `rules.ts`: default exclusions with reasons. Folders never opened: `.git`, `node_modules`,
  virtualenvs, vendor, build output and caches, editor settings, `.ssh`/`.aws`-style folders.
  Files never read: `.env*`, keys and certificates, `.npmrc`/`.netrc`, credentials and
  secrets files, Terraform state, lockfiles, minified/generated files, binaries and media,
  and any type the API does not accept as context.
- `gitignore.ts`: nested `.gitignore` files via the `ignore` package (ADR-037). Global
  excludes and `.git/info/exclude` are not readable from a browser.
- `scan.ts`: `scanFolder` walks the folder, reads only candidate files (≤ 512 KB each), checks
  binary/UTF-8, counts characters and lines, flags secrets, and then drops the contents.
  Limits: 50,000 entries, 20,000 files read, 30 MB read, depth 64 (truncation is reported).
  Cancellable (`AbortSignal`) with progress. `readFile` re-reads a scanned file later and
  reports `changed` if its size or modification time differ (used when files are added).
  Imports of JS/TS/Python files are parsed while the text is in memory and resolved against
  the folder once every path is known (`ScannedFile.imports`, `computedImports`).
- `tree.ts` (Stage 4.2): pure tree model used by the UI. `buildFileTree` (folders first,
  natural order; files classified `selectable` / `blocked` / `too-long` / `excluded`),
  `toggleSelection` (files, or all selectable files of a folder; never non-selectable ones),
  `selectedCounts` + `folderCheckState` (checked / mixed / unchecked in O(1) per row),
  `visibleRows` (expansion, search with matching branches expanded, excluded visibility,
  ARIA level/position), and `selectionTotals` (files, characters, estimated tokens,
  possible secrets, over-limit flags against `CONTEXT_LIMITS`). `locked` paths (files already
  in the review, the changed file) are never selected and are left out of folder states.
- `imports.ts` (Stage 4.3): lightweight import extraction (no full parser, ADR-040). Comments
  and string contents are masked first (JS: line/block comments, quotes, template literals
  with nested `${}` expressions, regex literals by preceding token; Python: comments and
  single/triple-quoted strings), then patterns find `import`/`export … from`/`require`/
  `import()`/`import x = require()` and Python `import`/`from … import` (multi-line,
  parenthesized, backslash continuations, several statements per line). Imports with computed
  paths are reported, never guessed.
- `resolve.ts` (Stage 4.3): `RepoIndex` (case-insensitive paths, file-name index, excluded
  files and folders) and `resolveImport`, with statuses `resolved` / `uncertain` (with a
  note) / `external` / `missing` / `excluded`. JS: relative paths with TS extension rules
  (`.js` → `.ts`, `index` files), `@/` and `~/` aliases and baseUrl-style paths (guessed from
  the root or `src/`, uncertain), `#` subpaths and bare specifiers external. Python: relative
  imports (`from . import a` resolves submodules), absolute imports from the root or `src/`,
  sibling modules and unique module-path matches (uncertain); single unknown names are
  treated as packages.
- `suggest.ts` (Stage 4.3): `buildDependencyGraph` (reverse edges), `findChangedFile`
  (exact path, unique path ending in either direction, or candidates), `suggestRelatedFiles`
  (step one: imported by the changed code from Version B (or the folder copy), imports removed
  by the change, importers, tests importing it, tests matched by name (uncertain); step two:
  dependencies of dependencies, importers of importers and their tests, explored from the 50
  strongest step-one files and capped at 100), scores with reasons, and `defaultSelection`
  (certain, selectable, no possible secrets, within the limits left by files already in the
  review). Role rules mirror the server's context builder.

### Secret detection: `packages/shared/src/secrets.ts` (Stage 4.1)

Conservative, pattern-based, shared by browser and API (ADR-038). `high` findings (private
keys, AWS, GitHub, Anthropic, OpenAI, Google, Slack, Stripe live keys) block a file with no
override. `possible` findings (hard-coded password/token assignments, credentials in URLs,
JWTs) require an explicit per-file confirmation, sent as `acknowledgeSecretWarning: true`.
`contextFileSchema` enforces this server-side for **every** context file, manual or folder.
Findings carry the rule, label, and line, never the matched text. The scanner does not claim
to find every secret.

### Compare flow

1. The user pastes two versions (plus an optional file name and language) and clicks **Compare**.
   Nothing is sent before that click.
2. The web app checks the shared size limits locally (character and line counters, button
   disabled when over limit), then `POST /api/compare`.
3. The API validates the body with `compareRequestSchema` (`parseRequest` in `validation.ts`) and
   calls `computeDiff()` from the review engine.
4. The engine returns a `DiffResult`. The route returns it unchanged.
5. The web client validates the response against `diffResultSchema` and `DiffView` renders it.
   If the inputs are edited afterwards, the result is marked stale.

### AI review flow (diff-only, Phase 2; unchanged when no related files are added)

1. After a comparison, the user clicks **Review with AI**. Nothing is sent to an AI provider
   before that click. It is blocked if the comparison is stale or over the review limits.
2. The web app `POST /api/review`s the same inputs that produced the diff.
3. The API validates them with `reviewRequestSchema` (`REVIEW_LIMITS`: 60,000 characters and
   2,000 lines per version) and calls `reviewChange()`.
4. The engine:
   - recomputes the diff with `computeDiff` (ADR-018);
   - returns `no_changes` without any AI call if nothing changed;
   - builds the versioned prompt (`review-v1`);
   - calls the configured `AiProvider` with a JSON Schema for the output.
5. The engine validates the output (envelope strictly, then each finding) and normalizes it:
   - line numbers are checked against the real file;
   - evidence is checked verbatim;
   - duplicates are dropped;
   - findings are sorted and given IDs.

   An invalid envelope, or a transient provider failure (429, 500, 502, 503, network timeout),
   gets one more call; never more than 2 provider calls in total (ADR-019 amendment).

6. The API returns a `ReviewResult`, or a `ReviewError` mapped to an HTTP error with
   `retryable`. The web client validates the result against `reviewResultSchema` before
   rendering it.

### Context-aware review flow (Phase 3)

1. The user adds related files (callers, types, tests) in the **Related files** panel: file
   picker, drag and drop, or paste. Files are read **in the browser** as UTF-8 text; binary,
   non-UTF-8, unsupported, and oversized files are rejected with a reason. Paths are editable
   (browsers expose only the file name) and are validated live: relative, no `..`, safe
   characters, supported extension, no duplicates, not the changed file itself.
2. Optional **Check context** calls `POST /api/context/prepare`. It runs the context builder
   only (no AI) and shows, per file, whether it would be sent in full, as excerpts, or not at
   all, and why.
3. **Review with AI** sends the same `ReviewRequest` with a `context` array. The API validates
   it with `contextFilesSchema` (limits, paths, binary, duplicates) before anything else.
4. The engine runs `prepareContext()`, then:
   - with at least one related file to send: prompt `review-context-v1` and the context output
     schema (`location.file`, `related[]`, `missingContext[]`);
   - with none left (all unrelated): the Phase 2 `review-v1` prompt, disclosed in limitations.
5. Findings are validated against **what the model was shown**: a primary location in a file
   that was not sent drops the finding; such a related location is dropped; lines outside the
   shown excerpt ranges become "unavailable"; evidence must appear in the cited file's shown
   lines. `origin` (`changed_file` / `cross_file`) is decided by the server from validated
   locations, never by the model.
6. The result carries `metadata.context` (the prepared summary), `scope: "with_context"`,
   `summary.missingContext` (what the AI said it could not determine), and limitations that
   state exactly what was and wasn't analyzed.

### Multi-file review flow (Stage 8.3)

1. The Git history or GitHub panel loads up to 5 picked files: the first into Step 1, the rest
   as `extraChanges` (Step 1 shows them as "Reviewed together").
2. Compare diffs every file through `/api/compare` (`useCompare` keeps one state for the set);
   the diff pane shows `DiffFileTabs`.
3. The review request adds `additionalChanges`. The engine diffs each file, runs
   `prepareMultiContext`, and sends one `review-multi-v1` request; `normalizeFindings` resolves
   locations per changed file; the result lists the files in `metadata.changes`.

### GitHub pull request flow (Phase 7, read-only)

1. **GitHub PR** in Step 1 opens `GitHubPanel` (a lazy chunk). The user pastes a pull request
   URL (`parsePullRequestUrl`) and, for private repositories, an optional token (component
   state only).
2. `createGitHubClient` calls `https://api.github.com` directly from the browser
   (`credentials: 'omit'`), validates responses with Zod, and reports the rate limit. Our API
   is not involved.
3. `loadPullRequestFile` reads base (A) and head (B, from the fork when there is one); excluded
   paths are never fetched, credentials and binaries are refused. **Load into Step 1** fills
   the form; **Add the other changed files as related files** adds head versions as `github`
   context entries through `mergeFolderEntries`.

### Local Git flow (Phase 6, read-only)

1. A scanned folder whose excluded items include `.git` shows **Git history**. Nothing in
   `.git` is read until the user clicks **Read Git history**.
2. The page asks the scan worker (`{ type: 'git', op }`); the worker loads the Git chunk
   (`src/repo/git-worker.ts`: `buffer` polyfill + `@ai-code-reviewer/repo-scan/git`) once.
3. `openGitRepository` builds an isomorphic-git file system (`createGitFs`) over the selected
   folder that sees only `.git/**` and the scan's analyzable files, and refuses every write.
   It refuses worktrees and packs over 300 MB.
4. Ops: `open` (branch, HEAD, branches, tags), `log` (20 latest), `changes` (two refs: tree
   walk comparing blob ids; working folder: SHA-1 of analyzable files via Web Crypto),
   `read` (both versions of one file, with exclusion, size, UTF-8, and credential checks).
5. **Load into Step 1** sets Version A/B and the file name (the repository path), so
   suggestions and the repository map follow. Nothing is sent until Compare / Review.

### Investigation flow (Phase 5)

1. In an expanded finding, the user clicks **Investigate** (one AI call; nothing automatic).
   The web app sends `{ review, finding }` to `POST /api/investigate`: the exact request that
   produced the review, and the finding as returned (bounded, treated as untrusted).
2. `investigateFinding` (`packages/review-engine/src/investigate/`) rebuilds the same diff,
   context, and repository map, renders `investigate-v1` (shared prompt sections), and calls
   the provider through `callStructured` (the review's time budget, retry, and error mapping).
3. Every quote is verified with `createCitationVerifier` (the finding validator's rules). A
   verdict stands only with a verified quote for it; otherwise it becomes inconclusive and a
   limitation explains why. Requested files are validated against the map.
4. The Investigation panel shows the verdict, quotes for and against (jump to code), open
   questions, and **Add … and investigate again** for requested files. `useInvestigations`
   keeps one state per finding and clears them when a new review arrives.

### Repository-mode review flow (Stage 4.4)

1. With a scanned folder and the changed file found in it, the page builds a **repository
   map** from the suggestions (`buildRepositoryMap` in `repo-scan`): paths, roles,
   availability, and import relations of related files, most relevant first, ≤ 200 entries and
   ≤ 8,000 characters of rendered text, shrinking to what the related files leave of the
   150,000-character budget. The user sees its exact text and can turn it off.
2. Review and Check context requests carry `mode: "repository"` and `repository`. The API
   validates the map (`repositoryMapSchema`: path rules, duplicates, the changed file, sizes)
   and the combined budget in `reviewRequestSchema`.
3. The engine prepares context as usual (`prepareContext`, also with zero files), then
   `prepareRepository` marks each entry shown / supplied / not supplied, and the
   `review-repo-v1` prompt and output schema (with `requestedFiles`) are used.
4. Findings are validated exactly as in context mode (only shown code can be cited).
   `validateRequestedFiles` keeps at most 5 requests for map entries that were not supplied and
   can be sent, using the map's path. The result adds `scope: "repository"`,
   `metadata.repository`, `summary.requestedFiles`, and a repository limitation.
5. The review panel lists the requested files; **Add … and review again** re-reads them through
   the scan worker, merges them into Related files (`mergeFolderEntries`), and sends one new
   review only if everything was added cleanly (ADR-043).

### Review engine: `packages/review-engine`

**Context builder** (`src/context/`, Phase 3). Provider-independent, deterministic, no I/O:

- `analyze-typescript.ts`: the TypeScript parser in **syntax-only** mode (`createSourceFile`, no
  type checker, no module resolution, no execution) for JS/TS/JSX/TSX. Collects imports with
  local aliases (ES modules, re-exports, `require`, dynamic `import()`), top-level declarations
  and class methods with line ranges, export status (including CommonJS), and identifier usage
  by line.
- `analyze-python.ts`: pattern-based Python analysis (`import`/`from … import` incl.
  multi-line lists, `def`/`class` blocks by indentation, top-level assignments, usage outside
  strings and comments).
- Other languages are not analyzed; changed names are found by whole-word search and labelled
  **name match** only.
- `line-index.ts` keeps line numbers identical to `splitLines` (CRLF/CR/LF only).
- `resolve-import.ts` resolves specifiers **only against supplied paths** (relative, `.js`→`.ts`,
  `index` files, `@/`/`~/` aliases and unique suffix matches; Python relative and absolute
  modules). Ambiguous suffixes resolve to nothing. Unresolved relative imports are reported as
  "not supplied"; packages are "external".
- `changed-symbols.ts`: innermost declarations touched by added/removed lines, labelled
  `modified`, `added`, or `removed`.
- `prepare-context.ts`: relationships (`imports_changed_file`, `references_changed_symbol`,
  `imported_by_changed_file`, `tests_changed_file`, `name_match`, `related_via_import` one hop
  in either direction), relevance ranking, exclusion of analyzable files with no link,
  duplicate-content exclusion, and excerpts (±15 lines around relevant lines, plus imported
  declarations) for files over 12,000 characters. Every decision has a plain-language reason.

**AI review** (`src/review/`, `src/ai/`):

- `AiProvider` (`src/ai/provider.ts`) is the engine's only view of a model:
  `generateStructured({ system, userMessage, jsonSchema, signal })` returns
  `{ output: unknown, model }`. Adapters throw `ProviderError` with a neutral `kind`.
- `reviewChange(input, { provider, signal, timeoutMs, maxAttempts, prompt, contextPrompt })`
  orchestrates the pipelines above. It owns the total time budget (`AbortSignal.timeout` combined with the
  caller's signal), the retry policy (`ai/retry-policy.ts`: one shared bound of 2 provider calls,
  bounded backoff, `providerCalls` and a limitation in the result), and the mapping to
  `ReviewError` codes. Requests with `x-ai-auto-retry: off` (evaluation) make exactly one call.
- `model-output.ts` holds the Zod schema the model must fill, plus `reviewOutputJsonSchema()`.
  The latter strips unsupported JSON Schema keywords and rewrites nullable type arrays as
  `anyOf`, so the schema is accepted by structured-output APIs.
- `normalize-findings.ts` turns model findings into `ReviewFinding`s (ADR-016), and in context
  mode checks cited files, shown line ranges, related locations (max 3), and origin (ADR-027).
- `prepare-context-summary.ts`: `prepareContextSummary(request)` for the free prepare endpoint.
- `prompts/`:
  - versioned `ReviewPrompt`s;
  - numbered listings that use the diff engine's own line splitting, so line numbers always agree;
  - submitted code treated as untrusted (tag-wrapped, closing tags escaped).

**Diff** (`src/diff/`, unchanged from Phase 1):

- `computeDiff(input, options?)` returns a structured, **line-based** diff of one file.
- **Normalization:** CRLF and CR are converted to LF before diffing, so line-ending-only
  differences never appear as changed lines. A trailing newline ends the last line instead of
  starting an empty one. The original line-ending style and the final-newline status of each
  version are reported in the result.
- **Algorithm:** jsdiff `diffArrays` (Myers) over lines, capped at `maxEditLength = 2000` edits
  (about 150 ms worst case for 10k-line inputs, since the call is synchronous). Above the cap
  it falls back to a **block replacement**: the common prefix and suffix are kept and the middle
  is shown as removed-then-added. These results have `minimal: false` (ADR-011).
- **Hunks** follow `git diff` conventions: changes plus `contextLines` (default 3, max 20) of
  context. Changes whose context touches are merged. `oldStart`/`newStart` follow the
  unified-diff rule (a side with 0 lines starts at the line _before_ the change).
- **Every line carries both line numbers** (`oldLineNumber`, `newLineNumber`, `null` on the side
  where it doesn't exist). Later phases will use these to point findings at exact lines.
- `detectLanguage(fileName)` maps known extensions to a language id and returns `null` rather
  than guessing (e.g. `.h` is ambiguous). An explicit `language` overrides detection. Since
  Phase 3 it lives in `packages/shared` (the web app labels related files with it) and is
  re-exported by the engine.

### API: `apps/api`

- Fastify 5, ESM, compiled with `tsc` to `dist/`.
- `src/app.ts` contains `buildApp(config)`, which assembles the Fastify instance without listening.
  Tests drive it with `app.inject()`.
- `src/server.ts` is the entry point. It loads optional `.env`, validates config, listens, and
  shuts down gracefully on SIGINT/SIGTERM.
- `src/config.ts` validates environment variables with Zod at boot, including the AI settings
  (`AI_PROVIDER` = `anthropic` | `gemini`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`,
  `AI_REVIEW_MODEL` (default per provider), `AI_REVIEW_EFFORT`, `AI_REVIEW_TIMEOUT_MS`,
  `AI_REVIEW_MAX_OUTPUT_TOKENS`, `AI_REVIEW_REFUSAL_FALLBACK`). Without a
  key the API starts normally and logs that AI review is disabled.
- `src/providers/` contains the composition root for AI:
  - `createReviewProvider(config)` returns the adapter, or `null` when there is no key;
  - `anthropic.ts` streams a Messages API request with `output_config.format` (structured
    output) and `effort`;
  - it adds refusal fallback (`fallbacks: "default"`) on supported models;
  - it maps SDK errors and stop reasons to `ProviderError`;
  - it logs nothing.
  - `gemini.ts` (ADR-022) calls `generateContent` with plain `fetch` and `responseJsonSchema`,
    sends the key in a header, makes exactly one call (the engine decides about retries), and
    logs nothing.
  - `openai-compatible.ts` (ADR-063) does the same for providers that speak OpenAI Chat
    Completions (OpenAI, OpenRouter, DeepSeek, xAI, Mistral AI, Groq, Together AI, Fireworks
    AI). `catalog.ts` records each one's base URL, structured-output mode (`json_schema`,
    `json_object_with_schema`, or `json_object` with the schema in the instructions), token
    parameter, output cap, and model filter. `http.ts` holds the shared `fetch` helpers.
- `src/host-check.ts` (ADR-056): refuses requests whose `Host` is not a loopback name (or the
  configured `HOST`) with `403 HOST_NOT_ALLOWED`, before any route runs.
- `src/routes/context.ts`: `POST /api/context/prepare` validates like a review and returns the
  context builder's `ContextSummary`. No AI call; logs counts only.
- `src/routes/review.ts`:
  - validates the request;
  - calls the engine with an AbortSignal that fires if the client disconnects;
  - maps `ReviewError` codes to HTTP statuses;
  - logs review metadata only.
- `src/validation.ts` provides `parseRequest(schema, data)`: Zod validation that throws a 400
  `VALIDATION_ERROR` listing `path: message` for each issue (ADR-012).
- `src/errors.ts`:
  - `ApiError(statusCode, code, message, { retryable })` is for errors that are safe to show
    clients. These pass through at any status.
  - The global error handler and not-found handler emit `ApiErrorResponse`.
  - Any other 5xx is masked as `INTERNAL_ERROR` and logged.
  - Fastify's own `FST_*` codes are mapped to public codes (`BAD_REQUEST`, `PAYLOAD_TOO_LARGE`,
    `UNSUPPORTED_MEDIA_TYPE`).
- Request bodies are not logged. Submitted code never appears in API logs.

| Endpoint                    | Request                                                                                                           | Success              | Errors                                                                                                                                                                                                                                                                                              |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/health`           | none                                                                                                              | `200 HealthResponse` | none                                                                                                                                                                                                                                                                                                |
| `POST /api/compare`         | `CompareRequest`: `original`, `modified`, `fileName?`, `language?`, `contextLines?`                               | `200 DiffResult`     | `400 VALIDATION_ERROR` / `BAD_REQUEST` (malformed JSON), `413 PAYLOAD_TOO_LARGE` (body > 4 MiB), `415 UNSUPPORTED_MEDIA_TYPE`                                                                                                                                                                       |
| `POST /api/context/prepare` | `ReviewRequest` (same as below)                                                                                   | `200 ContextSummary` | `400 VALIDATION_ERROR`, `413` (body > 2 MiB). Never calls an AI provider.                                                                                                                                                                                                                           |
| `POST /api/review`          | `ReviewRequest`: `original`, `modified`, `fileName?`, `language?`, `context?` (`REVIEW_LIMITS`, `CONTEXT_LIMITS`) | `200 ReviewResult`   | `400 VALIDATION_ERROR`, `413` (body > 2 MiB), `503 AI_REVIEW_NOT_CONFIGURED`, `429 RATE_LIMITED`, `503 PROVIDER_UNAVAILABLE`, `504 TIMEOUT`, `422 MODEL_REFUSED`, `502 PROVIDER_AUTH_FAILED` / `OUTPUT_TRUNCATED` / `PROVIDER_REQUEST_REJECTED` / `INVALID_MODEL_OUTPUT`. Errors carry `retryable`. |
| unknown route               | any                                                                                                               | none                 | `404 NOT_FOUND`                                                                                                                                                                                                                                                                                     |

**Limits** (`COMPARE_LIMITS` in shared): 200,000 characters and 10,000 lines per version, 255-char
file name, 50-char language, 0–20 context lines. Unknown request fields are rejected.

**Context limits** (`CONTEXT_LIMITS` in shared): up to 20 related files, 50,000 characters each,
150,000 characters in total; paths up to 255 characters, relative, no `.`/`..` segments, only
`A–Z a–z 0–9 space . _ - / @ + ( ) [ ]`, and a supported text/code extension. Content containing
NUL characters is rejected as binary. Duplicate paths (case-insensitive) and the changed file
itself are rejected. ZIP archives are not accepted (ADR-023).

### Frontend: `apps/web`

Design language, tokens, components, and rules: see the `frontend-design-system` skill
(ADR-029). Structure:

- `src/styles/tokens.css` (design tokens, dark default + `[data-theme='light']`),
  `src/styles/global.css` (base, keyframes, syntax/word-mark classes). Fonts bundled via
  `@fontsource-variable/inter` and `@fontsource-variable/jetbrains-mono`; icons from `lucide-react`.
- `src/theme/useTheme.ts` (persisted theme; `index.html` applies it before first paint),
  `src/brand.tsx` (the only place the product name and mark are defined).
- `src/ui/`: reusable primitives (`Button`, `IconButton`, `Badge`, `SegmentedControl`,
  `Callout`, `Meter`, `SkeletonCard`, `Toast`, `CodeText`).
- `src/layout/`: `TopBar` (brand, provider/model from `GET /api/health`, theme switch),
  `StepNav` (Code → Related files → AI review), `ActionBar` (tablet/mobile only).
- `src/highlight/`: lazy Shiki loader (one chunk per grammar, ADR-030) and
  `useHighlightedLines` (plain text fallback).
- `src/api/client.ts` is the **only** place that talks to the API and validates every response
  against shared schemas. Hooks: `useCompare`, `useContextCheck`, `useReview`, `useHealth`,
  `useMediaQuery`.
- `src/components/CompareForm.tsx`: file name, language override, two editors with line
  gutters (reset to the top together when replaced), file drop, "Try an example"
  (`src/examples/`), ⌘/Ctrl+Enter.
- `src/components/context/ContextPanel.tsx`: related files (picker, drop, paste), validation
  (including secret findings and the possible-secret confirmation), Check context, file
  preview, and the "Add files manually / Project folder (preview)" switch (manual default).
- `src/components/repo/GitPanel.tsx` (Phase 6): Git history (explicit Read, From/To,
  changed files, Load into Step 1).
- `src/hooks/useProjectFolder.ts` (Stage 4.4; lazy analysis since Stage 4.5): owns the folder scan (`useFolderScan`) and, at
  the page level, the dependency graph, the changed-file match or choice, the suggestions,
  the repository-map switch, and `readFiles` (re-read + re-check, `src/repo/read-for-review.ts`).
  `useRepositoryMap` sizes the map to the budget the related files leave. The analysis code
  (`src/repo/folder-analysis.ts`) is loaded by `loadFolderAnalysis()` when a scan starts, and
  `FolderPanel` is a `React.lazy` chunk (ADR-045). `App` uses it to
  build review requests and to add files the AI asked for.
- `src/components/repo/FolderPanel.tsx` + `src/hooks/useFolderScan.ts` + `src/repo/`:
  folder selection, a scan in a Web Worker (one worker per scan; after the scan it keeps only
  file handles so added files can be re-read, and is terminated on cancel, clear, a new scan,
  or unmount, so no folder access outlives the folder session, ADR-041), the scan summary,
  suggestions, and the selection bar with **Add N files to the review**. Added files are
  re-read, re-checked (path rules, size, credentials), and merged by `mergeFolderEntries`
  (`src/context/context-files.ts`), which skips duplicates, the changed file, and anything over
  the limits, and appends them as
  `origin: 'folder'` entries of the existing related-files list. Folder permissions are never stored. Below 640 px it shows a
  desktop-only notice. The panel stays mounted (hidden) after it is first opened, so switching
  to manual mode keeps the scan and selection.
- `src/components/repo/FileTree.tsx` (Stage 4.2): accessible tree (WAI-ARIA tree with
  `aria-checked`), search, excluded toggle. Rows are memoized with stable handlers so a click
  or key press re-renders only changed rows; rows use `content-visibility: auto`. No
  virtualization library (ADR-039). Selection lives in `FolderPanel`; files in the review show
  "In review" and the changed file "Changed file", both locked.
- `src/components/repo/SuggestedFiles.tsx` (Stage 4.3): ranked suggestions with reasons and
  badges (Direct / 2 steps, Test, Types, Uncertain, In review, Blocked, possible secret),
  the changed-file chooser, and the imports that cannot be suggested. Suggestions follow
  Step 1 edits through `useDeferredValue`.
- `src/components/repo/RepositoryMapCard.tsx` (Stage 4.4): what the repository map sends
  (count, size, exact text preview) and the switch to turn it off.
  `ReviewPanel` lists the map in the ready state and shows **Files the AI asked to see** with
  **Add … and review again** (ADR-043).
- `src/components/diff/`: `DiffViewer` (Unified/Split, Wrap, sticky gutter, word-level marks
  from the API, syntax colours, expandable unchanged lines, finding markers, jump targets) and
  `diff-model.ts` (arranges server hunks; no diffing).
- `src/components/review/`: `ReviewPanel` (ready / reviewing / error / clean / results),
  `FindingCard`, labels, Markdown export.
- `src/components/CodePeek.tsx`: read-only drawer for related-file locations.
- `src/App.tsx` composes the workflow and owns cross-panel state: comparison, related files,
  review, focused/expanded findings (scoped per review), jump target, preview, view on narrow
  screens, `j`/`k`.
- Layout: side-by-side panes ≥ 1280 px; view switch + bottom action bar below; single column
  < 640 px.

### Shared: `packages/shared`

- Zod schemas are the single source of truth for the web↔API contract: health, API error,
  compare request, diff result, context files and context summary, review request, finding, and
  review result.
  - Phase 3 extensions are backward-compatible: `context` is optional; findings gain
    `origin` (default `changed_file`) and `related` (default `[]`); locations may use side
    `context`; results gain `summary.missingContext`, `metadata.context`, and scope
    `with_context`.
  - `DiffLine` and `FindingLocation` are discriminated unions.
  - Severity, category, and confidence are closed enums. Confidence is ordinal evidence strength,
    not a probability (ADR-017).
  - `apiErrorResponseSchema` has an optional `retryable` flag.
- Depends only on `zod`. Contains no framework code and no I/O.
- Exposes TypeScript source in development and compiled `dist/` in production via the `source`
  export condition (ADR-005).

### Tooling

- One root ESLint flat config: type-aware `typescript-eslint`, `react-hooks`, and the web→engine
  import ban.
- One root Prettier config.
- Per-package `tsconfig` files extend `tsconfig.base.json`.
- Vitest per package. The web app runs in jsdom with React Testing Library.
- **No live AI calls in tests.** The engine uses in-memory fake providers, routes inject a fake
  `AiProvider`, and the Anthropic adapter is tested with the real SDK over a fake `fetch`.
- `pnpm check` = lint + typecheck + test + format check + build (ADR-021). After Stage 8.5:
  739 tests (shared 109, repo-scan 109, review engine 212, API 175, web 118, review-eval 16), all checks passing
  with no warnings. The scan worker is a separate ≈ 132 kB chunk loaded only when a folder is
  scanned.
- **End-to-end (`pnpm e2e`, ADR-044):** Playwright runs `e2e/*.spec.ts` in Chromium, Firefox,
  and WebKit against `vite preview` of the production build and a local API with no AI
  provider; review requests are answered in the browser. `e2e/accessibility.spec.ts` audits the main
  screens with axe-core (WCAG 2.1 AA) in both themes (ADR-053). `pnpm e2e:perf` measures a
  10,000-file project (results in `docs/PROJECT_ROADMAP.md`, Stage 4.5).
- The web build has an **initial-bundle budget** (500 kB of JavaScript every visitor downloads;
  ≈ 431 kB after Phase 5 (≈ 421 kB after Stage 4.5), since project folder mode and its analysis code are lazy-loaded, ADR-045) enforced by a small Vite plugin in `apps/web/vite.config.ts` (ADR-033).
  Lazily loaded syntax grammars are exempt from the size warning; the C++ grammar is ≈ 780 kB
  but is only fetched for C++ files.

### Public hosting and Bring Your Own Key (Phase 10, ADR-057, ADR-058)

```
Browser (key in tab memory) ──HTTPS──▶ one container ──HTTPS──▶ user's provider (user's key)
   GET /            static web app (`@fastify/static`, CSP, security headers)
   /api/*           Fastify API: host allowlist → abuse limits → routes
```

- **Key source:** `AI_KEY_SOURCE=server` (default, local: the key in `.env`) or `user`. In user
  mode `apps/api/src/providers/user-keys.ts` reads `x-ai-provider`, `x-ai-api-key`, and
  `x-ai-model` from each AI request, validates their format, and builds a provider for that
  request only (`ProviderResolver`). `POST /api/provider/check` lists the models a key can use
  (`providers/models.ts`, live discovery for all ten providers, ADR-063). The server refuses to
  start in user mode with a server key set.
- **Browser:** `apps/web/src/byok/key-store.ts` keeps at most one key per provider in memory,
  one of them active (never storage, cookies, or URLs); `api/client.ts` attaches the active key
  to `/api/review`, `/api/investigate`, and the key check only.
  `components/byok/ProviderSettings.tsx` (provider picker, key check, `ModelPicker`) is the
  settings dialog; the top bar opens it. Display data per provider (key page, monogram,
  preferred model) lives in `byok/providers.ts`.
- **Request pipeline (`apps/api/src/app.ts`):** error handling → host check (ADR-056,
  `ALLOWED_HOSTS`; `GET /api/health` answers any host; off on Vercel) → per-IP flood guard
  (`abuse-limits.ts`) → Firebase ID token check (`auth.ts`, ADR-060; sets `request.user`) →
  per-user AI limits per minute and day plus a cap on AI calls in flight (ADR-061, store in
  `rate-limit-store.ts`) → security headers and `no-store` for `/api/*` (`hosting.ts`) →
  static web app and client-side pages (`WEB_DIST_DIR`) → routes.
- **CSP:** built from the built `index.html` (the theme script by hash), at start-up or, on
  Vercel, at build time; with accounts it adds the Firebase sign-in sources (ADR-060). The web
  build never inlines fonts, and Zod runs `jitless` (`apps/web/src/zod-config.ts`), so no
  `unsafe-*` source is needed.
- **Logs:** pino JSON; request lines carry method, URL, host, client IP, status, time; the key
  header is redacted; route logs carry counts only.
- **Deployment:** Vercel through the Build Output API (ADR-062): `vercel.json`,
  `scripts/vercel-build.mjs` (static app, one bundled function from `apps/api/src/vercel.ts`,
  routes and headers), `scripts/vercel-preview.mjs`, `scripts/smoke-test.mjs`,
  `docs/DEPLOYMENT.md`. Stateless: no database or disk writes. The `Dockerfile` remains as a
  no-accounts self-hosting reference.

### Accounts (Phase 11, ADR-059 to ADR-061)

- **Pages:** `apps/web/src/Root.tsx` (eager: landing page `pages/Landing.tsx`, not-found) and
  the lazy `AuthedRoutes.tsx` (account pages in `pages/AuthPages.tsx`, the `/app` guard, the
  lazy reviewer). `router.tsx` is a small History API router.
- **Auth:** `auth/AuthProvider.tsx` loads `auth/firebase-service.ts` (Firebase client SDK, a
  separate chunk) behind the `AuthService` interface (`auth/types.ts`); `auth/config.ts` reads
  `VITE_FIREBASE_*` (none: local mode). The provider gives `api/client.ts` a token source, so
  every API call carries `Authorization: Bearer <ID token>`.
- **Account menu:** `components/account/` (log out, delete account with re-authentication).
- **API:** `apps/api/src/auth.ts` verifies tokens (`jose`, Google's public keys; emulator mode
  for tests); `runtime.ts` builds the verifier and rate-limit store from configuration for
  both entry points (`server.ts`, `vercel.ts`).

### Known limitations

Details in `docs/PROJECT_ROADMAP.md` and `docs/RELEASE_READINESS.md`:

- **Not deployed.** Without the optional Upstash store, rate limits are per instance.
- **Review quality** is measured on a small synthetic set with one free model.
- **Large inputs:** up to 5 changed files per review (60k chars / 2k lines per version, 270k
  total), related files capped at 20 / 50k each / 150k total, highlighting off above 3,000
  lines, expanded unchanged regions render in full, word-level marks skipped for lines over
  1,000 characters.
- **Secret detection is pattern-based** and cannot find every secret.
- **Browser support for project folders:** the picker API exists only in Chromium browsers;
  Firefox and Safari use the folder input, which lists every file before filtering. Only Chrome
  has been verified live (`docs/BROWSER_TESTING.md`).

---

## Planned architecture (agreed direction, not built)

### Additional AI providers

Ten providers are implemented (ADR-063). Adding one is described in `docs/PROVIDERS.md`.
Ollama (local models) was investigated and not built: a hosted server cannot reach a user's
`localhost`, and user-supplied endpoints would allow server-side request forgery.

### Persistence

None planned. Bring Your Own Key and a stateless server need no database; accounts live in
Firebase Authentication; storing users' code or keys is deliberately avoided (ADR-057 to
ADR-060). The only optional state is rate-limit counters (ADR-061).
