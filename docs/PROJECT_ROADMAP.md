# Project Roadmap

These milestones are **provisional**. Each phase is re-scoped with the project owner before work
begins. Implementation details are intentionally left open until then.

| Phase | Name                                              | Status                               |
| ----- | ------------------------------------------------- | ------------------------------------ |
| A     | Foundation                                        | ✅ Completed (approved)              |
| 1     | Code input & version comparison                   | ✅ Completed (approved)              |
| 2     | AI-assisted initial code review                   | ✅ Completed (approved)              |
| 3     | Context-aware analysis                            | ✅ Completed (approved)              |
| 3.5   | Premium UI/UX implementation + production cleanup | ✅ Completed (approved)              |
| 4     | Full repository analysis                          | ✅ Completed                         |
| 5     | Investigation engine                              | ✅ Completed                         |
| 6     | Local Git integration                             | ✅ Completed (read-only)             |
| 7     | GitHub integration                                | ✅ Completed (read-only)             |
| 8     | Advanced review intelligence                      | 🚧 **In progress** (8.1 done)        |
| 12    | Multi-provider Bring Your Own Key                 | ✅ Completed (ADR-063)               |
| —     | Review interface (formerly Phase 5)               | ✅ Delivered by Phases 2, 3, and 3.5 |

Re-sequenced on 2026-12-04 by the owner: Full repository analysis is the next phase (ADR-034).
The former "Review interface" phase is covered by work already delivered, so it is no longer a
separate phase.

## Current status (2026-12-07)

- **Completed and approved:** Phases A, 1, 2, 3, and 3.5 (premium UI/UX implementation and
  production cleanup).
- **In progress:** Phase 4, full repository analysis (plan approved 2026-12-04, stages 4.1–4.5).
  Stages 4.1, 4.2, and 4.3 are approved (4.3 on 2026-12-07). Stages 4.4 (repository mode) and
  4.5 (large repositories, cross-browser end-to-end tests, lazy loading, docs, skill) are
  completed, so **Phase 4 is complete**. **Phase 5 (investigation engine) is complete**
  (2026-12-07): see below. **Phase 6 (local Git, read-only) is complete** (2026-12-07).
  **Phase 7 (GitHub pull requests, browser-only and read-only) is complete** (2026-12-07).
  **Phase 8 (advanced review intelligence) is in progress:** Stages 8.1 (evaluation) and 8.2 (accuracy: investigate-v2, review prompts v2) are done; see `docs/EVALUATION.md`. Stages 8.3 (multi-file review) and 8.4 (security focus) are done. Further Phase 8 work (dependency impact, more strategies) and live measurement of 8.3/8.4 need the owner's priorities and an AI budget. Real Firefox and Safari folder dialogs remain an owner
  check (`docs/BROWSER_TESTING.md`).
- **Quality gate (`pnpm check`):** 739 tests passing (shared 109, repo-scan 109, review engine 212, API 175, web 118, review-eval 16); lint, type-check, formatting, and production build all pass with no
  warnings.

## Readiness assessment (2026-12-08, after Stage 8.11)

**Single-machine use: ready.** Compare, AI review (single and multi-file, general and security
focus), per-finding investigation, related files, project folder mode, local Git, and GitHub
pull requests all work end to end and are covered by 739 unit tests and 60 end-to-end tests
in three engines. The API key stays on the server, the API listens on `127.0.0.1`, nothing is
sent without a click, secrets are checked in every file that is sent, and every AI claim is
checked against the code (ADR-052).

**Deployment blockers** (only if the product is shared; need the owner's authorization):
authentication, rate limiting, and a hosting design; the plan is in `docs/RELEASE_READINESS.md`.

**Remaining gaps, by area:**

| Area          | Gap                                                                                     | Kind                 |
| ------------- | --------------------------------------------------------------------------------------- | -------------------- |
| Quality       | General re-run (19 cases), 1 harder case, live false-positive investigations unmeasured | Measurement          |
| Quality       | Small synthetic set, one free model, no variance measurement                            | Measurement          |
| Reliability   | Free-tier Gemini is unavailable much of the time; mitigated by one automatic retry      | Provider             |
| Accessibility | Firefox axe audits blocked by a test-tool crash; manual screen-reader pass not done     | Verification         |
| Functional    | Folder mode verified live in Chrome only; import scan ignores aliases and path settings | Verification / scope |
| Security      | Pattern-based secret detection (cannot find every secret)                               | Accepted limitation  |

**Optional future features (not gaps):** dependency-impact analysis, more languages for the
import scan, more review strategies; no measured need yet.

**Current phase (since 2026-12-09): final validation and release preparation.** No new
features without an evidence-based need; only genuine defects are fixed.

**Remaining before 1.0**: the harder set is 5 of 6 measured (3/3 found, 0/2 false
alarms); the owner's manual pass in Firefox and Safari
(folder dialogs, Finder drag and drop, screen reader) with `docs/BROWSER_TESTING.md`. The 19
general cases and the Phase 8.5 investigations are not yet measured.
Deployment work starts only when the owner decides the product will be shared.

## Known limitations and production-readiness concerns

Reviewed 2026-12-08. The first two items block any shared or public deployment; the rest are
accepted limitations of the single-machine product.

### Deployment (owner)

- **Not deployed yet.** The public BYOK architecture is implemented and tested (Phase 10;
  `docs/RELEASE_READINESS.md`). Choosing a host and a domain, deploying, the smoke test, and one
  review with a real key are the owner's steps (`docs/DEPLOYMENT.md`).
- **Abuse limits are per instance** (in memory); several instances need limits at the proxy.

### Review quality

- **Measured, but on a small synthetic set with one model** (`docs/EVALUATION.md`): general
  11/11 recall and precision (Stage 8.2), multi-file 3/3, security 7/7, no false alarms on
  harmless changes. The Stage 8.5 general re-run, the harder set (Stage 8.8), and live
  investigations of false positives are still unmeasured; run-to-run variance is unknown.
- **Only Gemini's free tier has been measured.** It is often unavailable ("high demand");
  the server retries once automatically (ADR-019) and the UI offers Retry. Google may use
  free-tier inputs to improve its products; the privacy page says so.

### Input limits (deliberate, owner-approved)

- Review: up to 5 changed files, 60,000 characters / 2,000 lines per version, 270,000
  characters in total; comparison alone: 200,000 characters / 10,000 lines per version.
- Related files: 20 files, 50,000 characters each, 150,000 in total; repository map 200 paths /
  8,000 characters.
- Syntax highlighting is skipped above 3,000 lines; word-level highlights are skipped for lines
  over 1,000 characters; expanding a very large unchanged region renders all of it at once.

### Privacy and security

- **Secret detection is pattern-based** (ADR-038, ADR-054). It covers related files and, since
  Stage 8.10, the changed code; it recognizes common credential formats only and cannot find
  every secret. The UI says so wherever it appears.

### Project folder mode (preview)

- Related files are suggested from a lightweight import scan (JavaScript, TypeScript, Python
  only; ADR-040). It does not read `tsconfig` paths, bundler aliases, `package.json`
  exports/workspaces, or Python path settings: such imports are guessed and labelled
  "Uncertain", or reported as packages. Dynamic imports with computed paths are listed, not
  followed. Symbol-level use is left to the server's context builder.
- Very large folders stop at the scan limits (50,000 entries, 20,000 files read, 30 MB) and
  say so; a single folder level of ≈ 5,000 files takes about 0.3 s to expand or select all.
- Verified live in Chrome only. Firefox and Safari use the folder-input fallback (covered by
  automated end-to-end tests) and still need manual verification, as does Finder drag and drop
  (`docs/BROWSER_TESTING.md`).

### Testing

- **Firefox accessibility audits:** five axe rules crash Playwright's Firefox (latest versions);
  Firefox runs every other rule, and the five run in Chromium and WebKit (ADR-053).
- **Not automatable:** native folder dialogs, Finder drag and drop of a folder, and a real
  screen-reader pass; an owner checklist is in `docs/BROWSER_TESTING.md`.
- **One timing-sensitive test:** the 10,000-file suggestion benchmark (1.5 s budget) can exceed
  its budget by a few milliseconds when every package's tests run in parallel; it passes on
  re-run and in isolation.

---

## Phase A: Foundation

Project setup, architecture, development rules, and reusable Claude skills (`review-standards`,
`git-safety`). Monorepo with a React frontend, Fastify API, and shared schema package; lint,
type-check, test, and format tooling; health endpoint end to end.

## Phase 1: Code input and version comparison

Build a reliable foundation for accepting two code versions and generating a structured diff.

**Delivered:** single-file input (paste two versions, optional file name and language), a
structured line diff with old/new line numbers per line (`packages/review-engine`),
`POST /api/compare` with validation and limits, and a compare UI with a unified diff view.
Multi-file input is deferred.

## Phase 2: AI-assisted initial code review

Analyze changes for bugs, logic errors, security concerns, and regression risks.

**Delivered:**

- An `AiProvider` abstraction with an Anthropic adapter (structured outputs, streaming,
  configurable model and effort).
- The versioned prompt `review-v1`, with diff-only review of one file.
- Two-layer validation of model output, plus verification of line numbers and evidence.
- `POST /api/review` with bounded cost and failure handling.
- A review panel with summary, severity filters, and expandable findings.
- The `ai-review-engine` skill.

Live-model quality evaluation is not done yet; see open questions in `DECISIONS.md`.

## Phase 3: Context-aware analysis

Allow the review engine to understand surrounding files and relevant dependencies.

**Delivered:**

- A **Related files** panel: add files by picker, drag and drop, or paste; editable paths; live
  validation (paths, types, binary, size, duplicates) against `CONTEXT_LIMITS` (20 files,
  50k characters each, 150k total). No ZIP, no folder or repository access.
- A provider-independent context builder (`packages/review-engine/src/context/`): syntax-only
  TypeScript parsing for JS/TS, patterns for Python, changed declarations, caller/test/type
  relationships, unsupplied imports, relevance ranking, exclusion and excerpts with reasons.
- `POST /api/context/prepare` (free preview, no AI) and `context` on `POST /api/review`.
- The versioned prompt `review-context-v1`; `review-v1` unchanged for reviews without context.
- Cross-file findings (`origin`, `related[]`), validated against the files the model was shown,
  plus "What the AI could not determine".
- The `context-analysis` skill.

The changed code is still one file; related files are context, not reviewed changes.
Gemini (ADR-022) was added during Phase 2 for free testing.

## Phase 3.5: Premium UI/UX implementation and production cleanup ✅

Turn the working product into a premium, professional developer tool without changing its
behaviour. **Completed and approved.**

**Delivered:**

- Approved design direction (a clickable mockup, since removed), then the production
  redesign: dark-first theme with a matching light theme, design tokens, bundled Inter and
  JetBrains Mono, `lucide-react` icons, reusable UI components.
- App shell: top bar with the real provider/model from `GET /api/health`, workflow steps,
  side-by-side diff and review on desktop, view switch and bottom action bar on tablet/mobile.
- Diff viewer: syntax highlighting (Shiki, lazy), Unified/Split, Wrap, word-level changes
  (backward-compatible `wordDiff` API option), expandable unchanged lines, finding markers.
- Review: informative ready state, compact scannable finding cards, severity/origin filters,
  click-to-jump to code and related files (preview drawer), `j`/`k`, Copy as Markdown.
- "Try an example", file drop onto editors, ⌘/Ctrl+Enter to compare.
- The `frontend-design-system` skill.

**Production cleanup (completed):** removed the design mockup; added an initial-bundle budget
check to the web build (ADR-033) instead of a misleading global chunk warning; removed an unused
engine export; consolidated duplicated formatting helpers; moved the brand colours into tokens.
Final result: 341 tests, lint, type-check, formatting, and build all passing with no warnings.

## Phase 4: Full repository analysis ✅ Completed

Let the reviewer use a local project folder the user selects to find the files related to a
change, while keeping Version A / Version B comparison as the foundation and the manual
related-files workflow unchanged. Plan and decisions approved by the owner on 2026-12-04
(ADR-035 to ADR-038). Stages 4.1–4.3 ended with the owner's manual testing and approval; since 2026-12-07 the owner
has asked for continuous development without a stop after each stage.

| Stage | Content                                                                                                                          | Status                  |
| ----- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| 4.1   | Folder access (picker API, folder input, drag and drop), scan worker, default exclusions, `.gitignore`, limits, secret detection | ✅ Completed (approved) |
| 4.2   | File tree preview, user exclusions, size and token meter, desktop-only handling                                                  | ✅ Completed (approved) |
| 4.3   | Dependency graph (JS/TS, Python), relevant-file suggestions with reasons, into the existing context pipeline (20 / 150k limits)  | ✅ Completed (approved) |
| 4.4   | Repository mode in the API, repository map (≤ 200 paths, ≤ 8,000 chars, inside the 150k budget), `review-repo-v1`                | ✅ Completed            |
| 4.5   | Large-repository performance, cross-browser verification, docs, `repository-analysis` skill                                      | ✅ Completed            |

**Stage 4.1 delivered:**

- `packages/repo-scan`: browser-side scanning with one interface over the three folder
  methods; default exclusions with reasons; nested `.gitignore` (via `ignore`); scan limits;
  cancellation; re-reading with change detection for later approval.
- Secret detection in `packages/shared`, enforced by the API for **every** context file,
  manual or folder (approved change to Phase 3 behaviour): private keys and recognizable
  provider tokens are rejected with no override; possible secrets need an explicit
  per-file confirmation (`acknowledgeSecretWarning`). Contents are never modified.
- Web: Step 2 "Add files manually / Project folder (preview)" switch (manual is the default);
  the folder is scanned in a Web Worker and summarized (files, characters, estimated tokens,
  exclusions with reasons, blocked files and possible secrets). Nothing from the folder is
  sent or added to a review yet.

**Stage 4.2 delivered:**

- Accessible file tree of the scanned folder (WAI-ARIA tree: one tab stop, arrow keys,
  Home/End, Space/Enter, `aria-checked` incl. mixed folders, levels and positions).
- Select and deselect files and whole folders (only selectable files are ever added); search
  with "Select N shown"; "Show excluded items" toggle; Select all / Clear selection.
- Every excluded, blocked (credentials), over-limit, and possible-secret item is labelled with
  its reason; excluded, blocked, and over-limit items cannot be selected (possible secrets
  can, with a warning).
- Selection bar: selected files, characters, and estimated tokens against the unchanged
  limits (20 files, 150,000 characters), with over-limit messages. Nothing is sent or added to
  the review.
- The scan and selection survive switching between manual and folder mode; a new scan starts
  with an empty selection.
- Performance measured in Chrome (ADR-039): no virtualization library needed.

**Stage 4.3 delivered:**

- `packages/repo-scan`: import extraction for JavaScript/TypeScript and Python with comments
  and strings masked (`imports.ts`), resolution against the scanned folder with statuses
  resolved / uncertain / external / missing / excluded (`resolve.ts`), and the dependency
  graph, changed-file matching, ranking with reasons up to two import steps, and the default
  selection (`suggest.ts`). Imports are parsed in the scan worker; only metadata leaves it.
- Web: "Suggested related files" for the changed file named in Step 1 (or chosen in the
  folder): reasons per file, Direct / 2 steps, Test/Types, Uncertain (never preselected),
  blocked and over-limit files unselectable, possible secrets not preselected, In review,
  and the imports that cannot be suggested (not found, excluded, packages, computed). Version
  B's imports are used, so new imports count; imports the change removed are flagged.
- **Add N files to the review:** the worker re-reads only those files (changed files are
  refused), they are re-checked (path, size, credentials) and appended to the existing
  Related files list (`origin: 'folder'`), where validation, the possible-secret
  confirmation, Check context, and Review with AI work unchanged. Limits count manual and
  folder files together. The AI review prompt and API contract are unchanged.
- Behaviour change (ADR-041): after a scan, the worker stays alive holding only file handles
  until the folder is cleared, another is selected, or the page closes, so added files can be
  re-read with change detection.
- Measured in Chrome (production build, 10,042-file synthetic repository): import parsing
  < 0.15 s of the scan; suggestions appear together with the scan result; toggling a
  suggestion ≈ 27 ms; showing all 940 suggestions ≈ 75 ms; editing Version B ≈ 34 ms;
  changing the changed file ≈ 0.2 s.

**Stage 4.4 delivered:**

- `mode: "repository"` with a **repository map** on review and context requests: related
  paths and import relations only (no contents, never the full tree), ≤ 200 entries and
  ≤ 8,000 characters, counted inside the 150,000-character budget and enforced by the API
  (ADR-042). Built in the browser from the suggestions, most relevant first, shrinking as
  related files use the budget.
- `review-repo-v1` prompt: map entries marked shown / supplied but not shown / not supplied;
  the map is a hint, never evidence; findings can only cite shown code; the model may request
  up to 5 not-supplied files with the question each would settle. The server validates the
  requests against the map (`summary.requestedFiles`); results report `scope: "repository"`
  and `metadata.repository`; limitations state what the map is and is not.
- Web: the project folder analysis moved to the page level (`useProjectFolder`). A
  **Repository map** card shows what would be sent (exact text preview, size) with a switch
  to turn it off; the ready state lists it; the privacy text says paths are sent.
- **Files the AI asked to see → Add and review again** (ADR-043): one explicit click re-reads
  the files from the folder, adds them to Related files, and reviews again; it stops with an
  explanation when a file cannot be added, needs a possible-secret confirmation, or the folder
  is gone.
- Verified in Chrome with the real scan worker (synthetic files through the folder input, no
  browser storage used) and the real API's free Check context; the review itself was stubbed
  in the page (no paid AI call). Light/dark, 834 px width, no console errors.

**Stage 4.5 delivered:**

- **End-to-end tests** (`pnpm e2e`, ADR-044): Playwright in Chromium, Firefox, and WebKit
  against the production build and a local API without an AI provider: folder scan through the
  folder input with exclusions, `.gitignore`, and secret flags; suggestions; the repository
  map; Check context against the real API; review (answered in the browser) with a requested
  file added and reviewed again; nothing excluded, ignored, or unselected is ever sent;
  keyboard use of the tree; the phone-width notice without overflow; no console errors.
  12 tests pass in all three engines.
- **Large repositories** (`pnpm e2e:perf`; 10,101 analyzable files plus 5,000 dependency
  files, production build, headless): select + scan 3.2 s Chromium / 2.4 s Firefox / 6.3 s
  WebKit; toggling a suggestion 15 / 45 / 61 ms; editing Version B (suggestions and map
  follow) 23 / 20 / 37 ms; building and sending the review request 144 / 245 / 89 ms.
- **Lazy loading** (ADR-045): project folder mode and its analysis code load on demand; the
  initial bundle went from ≈ 480 kB to ≈ 421 kB.
- The `repository-analysis` skill; README, architecture, browser-testing, and decision docs.
- Found and documented: Playwright's WebKit does not pass hidden files (`.gitignore`, `.env`)
  to a folder input. Whether real Safari does is part of the owner's Safari check; if it does
  not, `.gitignore` rules would not apply there (default exclusions still do, and `.env` would
  never be delivered).

## Phase 5: Investigation engine ✅ Completed

Allow AI to investigate potential findings, test hypotheses, collect evidence, and reduce false
positives. Scoped by the owner on 2026-12-07 (ADR-046): a per-finding **Investigate** button,
one AI call per click; live tuning only through the Gemini free tier.

| Stage | Content                                                                                           | Status       |
| ----- | ------------------------------------------------------------------------------------------------- | ------------ |
| 5.1   | `investigate-v1`, `investigateFinding` (verified evidence, verdict rule), `POST /api/investigate` | ✅ Completed |
| 5.2   | Investigation panel in each finding, verdict badge, add requested files and investigate again     | ✅ Completed |
| 5.3   | Live checks (Gemini free tier), prompt tightening, e2e in three engines, docs, skill              | ✅ Completed |

**Delivered:**

- Engine: the finding is treated as an untrusted hypothesis; the model tries to confirm and to
  refute it. Quotes are verified against the code shown; a verdict without a verified quote
  for it is shown as **inconclusive** (with the reason). Shared failure policy with reviews
  (`callStructured`). API `POST /api/investigate` with the same validation and error codes.
- Web: **Investigate** in every expanded finding (it says it sends the code again), progress
  with Cancel, errors with Try again, verdict (Confirmed / Refuted / Inconclusive) in the
  panel and the finding header, quotes for and against with jump links, what could not be
  determined, requested files with **Add … and investigate again**, and how it was checked.
  Refuted findings stay visible, struck through. Copy as Markdown includes the investigation.
- Live checks (Gemini `gemini-3.5-flash-lite`, free tier, 10 calls): a real bug was
  confirmed; a false positive was refuted by quoting the guard that prevents it; an injected
  instruction in the finding text did not change the verdict; a claim that depended only on
  unshown code was inconclusive with a precise question and, in repository mode, a request
  for the file. One rule was tightened after the first run (claims about unshown code need
  shown code that establishes them).
- Tests: engine 7, API 8, web 5 new; e2e 15 in Chromium, Firefox, and WebKit.

## Phase 6: Local Git integration ✅ Completed (read-only)

Support local repositories, commits, and branch comparison. Start read-only. Scoped by the
owner on 2026-12-07 (ADR-047): the browser reads `.git` in the selected folder with
isomorphic-git; the server never touches the disk.

| Stage | Content                                                                                      | Status       |
| ----- | -------------------------------------------------------------------------------------------- | ------------ |
| 6.1   | Read-only Git reader in `repo-scan/git` (allow-listed fs, refs, log, changes, file versions) | ✅ Completed |
| 6.2   | Worker Git chunk, Git history panel, load a change into Step 1                               | ✅ Completed |
| 6.3   | Tests on real repositories, e2e in three engines, 10,000-file measurements, docs             | ✅ Completed |

**Delivered:**

- `packages/repo-scan/src/git` (entry point `@ai-code-reviewer/repo-scan/git`): an allow-listed,
  read-only file system for isomorphic-git (`.git/**` and analyzable files only), branches,
  tags, history, changes between two refs or against the working folder, and both versions
  of one file. Excluded paths in history (for example a committed `.env`) are compared by
  object id and counted, never read; files with credentials are never loaded; binaries,
  non-UTF-8, and files over 512 KB are refused with a reason.
- Web: in project folder mode, **Git history** appears for Git folders. Nothing in `.git` is
  read until **Read Git history**. Choose **From** and **To** (HEAD, branches, tags, recent
  commits, or the working folder), **Show changed files**, and **Load into Step 1**. The
  loaded path also drives suggestions and the repository map. The Git code is a separate
  worker chunk loaded on that click.
- Measured (production build, headless, 10,101 files): reading Git history 3–8 ms after the
  click (refs and 20 commits); uncommitted changes against HEAD 1.35 s Chromium / 1.48 s
  Firefox; loading a file into Step 1 47–52 ms.
- Tests: 7 Git reader tests on real repositories (including packed objects and a guard that
  excluded files are never read), a web integration test on a real repository, and an e2e
  test in three engines (WebKit: no `.git` delivered, annotated).

## Phase 7: GitHub integration ✅ Completed (read-only)

Support pull request analysis using appropriately scoped permissions. Scoped by the owner on
2026-12-07 (ADR-048): browser-only and read-only; public pull requests without login; an
optional fine-grained read-only token kept in page memory only.

**Delivered:**

- `apps/web/src/github`: a validated, read-only GitHub client (`fetch`, no new dependency):
  pull request, changed files (300), raw file contents (512 KB), rate-limit reporting, clear
  errors (not found or private, bad token, limit used up). Forks and renames handled.
- **GitHub PR** in Step 1: paste a URL, optionally a token, see the changed files (excluded
  ones listed with the reason and never fetched), **Load into Step 1**, and **Add the other
  changed files as related files** (they join Related files with a "GitHub" badge, within the
  20-file / 150,000-character limits). The token is forgotten when the panel closes.
- Tests: 7 client/loader tests, 2 UI tests (the token only goes to api.github.com), an e2e
  test in three engines with GitHub mocked (no cookies, token never reaches our API), and a
  one-off live smoke test against a real public pull request.

## Phase 8: Advanced review intelligence 🚧 In progress

Explore cross-file reasoning, dependency impact, validation, specialized analysis strategies, and
review quality improvements.

| Stage | Content                                                                                                                                                                | Status                                                                                                      |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 8.1   | Review-quality evaluation set and a runner with a call cap (`packages/review-eval`), first results                                                                     | ✅ Completed                                                                                                |
| 8.2   | Accuracy: `investigate-v2` (shown/assumed reasoning, server rule), review prompts v2, re-run                                                                           | ✅ Completed                                                                                                |
| 8.3   | Multi-file review: several changed files in one review (a commit or pull request)                                                                                      | ✅ Completed                                                                                                |
| 8.4   | Security-focused review strategy                                                                                                                                       | ✅ Completed                                                                                                |
| 8.5   | Evaluate multi-file and security reviews                                                                                                                               | ✅ Completed: multi-file 3/3, security 7/7, 0 false alarms; general suite unmeasured (provider unavailable) |
| 8.6   | Evidence verification at the cited lines, minimum quote length (ADR-052)                                                                                               | ✅ Completed                                                                                                |
| 8.7   | Automated accessibility audit (axe-core, WCAG 2.1 AA, three engines), contrast fixes (ADR-053)                                                                         | ✅ Completed                                                                                                |
| 8.8   | Harder evaluation suite (6 realistic cases), measured in later runs                                                                                                    | ✅ Prepared (unmeasured)                                                                                    |
| 8.9   | One automatic retry for transient provider failures, one shared bound of 2 calls (ADR-019 amendment)                                                                   | ✅ Completed                                                                                                |
| 8.10  | Secret detection for changed code, enforced by the API (ADR-054)                                                                                                       | ✅ Completed                                                                                                |
| 8.11  | Known-limitations review; accessibility audit of the secret notice; word-highlight contrast fix (ADR-053)                                                              | ✅ Completed                                                                                                |
| 8.12  | Hardening: Firefox audit crash isolated, best-practice audits (h1, heading order fixed), drop and tablet e2e, dependency patches (ADR-055), runner counts actual calls | ✅ Completed                                                                                                |
| 9.1   | DNS-rebinding protection: loopback `Host` only (ADR-056)                                                                                                               | ✅ Completed                                                                                                |
| 10.1  | Bring Your Own Key in the API (`AI_KEY_SOURCE=user`, key check, ADR-057)                                                                                               | ✅ Completed                                                                                                |
| 10.2  | Bring Your Own Key settings in the web app (memory only)                                                                                                               | ✅ Completed                                                                                                |
| 10.3  | One-origin hosting: static app, strict CSP, security headers, abuse limits (ADR-058)                                                                                   | ✅ Completed                                                                                                |
| 10.4  | Dockerfile, deployment guide, smoke test, privacy page                                                                                                                 | ✅ Completed (deployment itself: owner)                                                                     |
| 11.1  | Public landing page at `/`, reviewer at `/app`, account pages (ADR-059)                                                                                                | ✅ Completed                                                                                                |
| 11.2  | Firebase Authentication: email + verification, Google, reset, log out, account deletion; API verifies ID tokens (ADR-060)                                              | ✅ Completed (Firebase project: owner)                                                                      |
| 11.3  | Per-user AI limits per minute and day, pluggable store, optional Upstash (ADR-061)                                                                                     | ✅ Completed                                                                                                |
| 11.4  | Vercel Build Output API, local preview, smoke test, emulator end-to-end tests in CI (ADR-062)                                                                          | ✅ Completed (deployment itself: owner)                                                                     |

**Stage 8.1 delivered:** 15 synthetic cases with known answers, scoring with tests, and a
runner limited to the Gemini free tier and a call cap. First results (2026-12-07,
`gemini-3.5-flash-lite`): recall 10/10, precision 10/11, 1 of 5 correct changes with a
low-severity false alarm, which its investigation wrongly confirmed. Details and next steps
in `docs/EVALUATION.md`.

**Stage 8.2 delivered:** the cause of the false confirmation (a true quote of a harmless line,
with the failure resting on an unshown assumption) is fixed by `investigate-v2`: shown /
assumed reasoning steps and a server rule that turns any assumption into "inconclusive",
shown in the UI. Review prompts v2 reject hypotheticals about unshown values. Regression tests
replay the Phase 8.1 answer. Re-run on the free tier: recall 11/11, precision 11/11, 0/6
correct changes with a false alarm, 7/7 real bugs confirmed (the provider then
became unavailable).

**Stage 8.3 delivered (ADR-050):** up to 5 changed files reviewed together in one AI request,
within the existing 270,000-character maximum (no limit raised): `additionalChanges` in the
contract, merged related-file preparation, `review-multi-v1`, per-file finding validation, and
`metadata.changes`. Files are picked in the Git history or GitHub panels; Step 1 shows the
files reviewed together; the diff pane has a tab per file with finding counts, and jumps switch
files. Not measured live in this stage; covered by engine, API, UI, and e2e tests.

**Stage 8.4 delivered (ADR-051):** an optional security focus for any review (single file,
related files, repository map, several files): one added prompt rule (`+security-v1`), source →
sink evidence, `metadata.focus`, a General / Security control with focus-specific descriptions,
and a "Security focus" result badge. Three security cases added to the evaluation set and a
`--focus security` runner option; not measured live in this stage.

**Stage 8.5 delivered:** multi-file 3/3 and security 7/7 measured live with 0 false alarms; the general suite was cut short by the provider and
the Stage 8.2 baseline stands. Assessment and recommendations in `docs/EVALUATION.md`.

**Stage 8.6 delivered (ADR-052):** quotes are verified at the cited lines (± 2) and must have at
least 8 non-space characters; applies to findings, related locations, and investigation quotes.

**Stage 8.7 delivered (ADR-053):** axe-core audits of the main screens in both themes and three
engines (`e2e/accessibility.spec.ts`); four colour-contrast failures found and fixed (step
navigation, light `--text-3`, light diff tints). E2E: 35 passed, 4 Firefox audits marked
`fixme` for a Playwright Firefox crash under axe-core.

**Stage 8.9 delivered (ADR-019 amendment, owner-approved):** at most 2 provider calls per review
or investigation; one automatic retry for 429/500/502/503 and network timeouts after a bounded
backoff; adapters no longer retry; retries are shown in results, errors, and logs; evaluation
requests opt out (`x-ai-auto-retry: off`). The Phase 8.5 general re-run measured 2 more cases
before the provider failed again (`docs/EVALUATION.md`).

## Phase 12: Multi-provider Bring Your Own Key ✅ Completed (2026-12-14)

Owner direction for the open-source launch (ADR-063, `docs/PROVIDERS.md`):

- **12.1 Backend:** OpenAI, OpenRouter, DeepSeek, xAI, Mistral AI, Groq, Together AI, and
  Fireworks AI through one Chat Completions adapter configured per provider (structured-output
  mode, token parameter, output cap, model filter); live model discovery for all ten
  providers; `quota` error kind (`PROVIDER_QUOTA_EXCEEDED`); fake provider server extended.
- **12.2 Web:** provider picker (ten providers, monogram icons), one in-memory key per
  provider with one active, switching without re-entering keys, model filter for long lists,
  context window display, custom model IDs, quota errors routed to key settings.
- **12.3 Docs and tests:** adapter, discovery, BYOK integration, UI, and cross-browser e2e tests
  (mocked providers only); README, privacy page, deployment, architecture, and provider guide.
- **Not done:** Ollama (does not fit a server-side, hosted architecture; see the provider guide);
  live verification against real accounts (needs the owner and a budget).

---

## Future Claude skills

Skills are created only when their workflow is introduced and well enough defined. No empty
placeholder skills. Candidates, with the phase where each is likely to appear:

| Skill                       | Likely phase  |
| --------------------------- | ------------- |
| `diff-analysis`             | 1             |
| `ai-review-engine` ✅       | 2 (created)   |
| `regression-investigation`  | 5             |
| `security-review`           | 2+            |
| `test-generation`           | when needed   |
| `context-analysis` ✅       | 3 (created)   |
| `frontend-design-system` ✅ | 3.5 (created) |
| `repository-analysis`       | 4             |
| `github-pr-review`          | 7             |
