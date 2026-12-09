# Review quality evaluation

Phase 8 starts by measuring review quality (2026-12-07): a small set of
synthetic changes with known answers, run through the real API against the **Gemini free
tier**, with a cap on provider calls per run.

## How to run

```sh
pnpm dev:api                                   # the API with the Gemini provider configured
pnpm --filter @ai-code-reviewer/review-eval eval -- --max-calls 60
# options: --only id1,id2   --no-investigate   --api http://127.0.0.1:3001
```

The runner (`packages/review-eval/src/run.ts`) refuses any provider other than Gemini unless
`--allow-provider` is given (other providers are billed), counts every request
as two provider calls (the API retries unreadable output once), retries "temporarily
unavailable" twice with backoff within the call cap, stops gracefully when the provider stays
unavailable, and writes details to `packages/review-eval/results/` (git-ignored).

## Cases and scoring

`packages/review-eval/src/cases.ts`: 10 changes that introduce one real bug each (empty
`reduce`, off-by-one, inverted admin check, missing `await`, SQL injection, discount
regression breaking a caller, removed `None` check, mutable default argument, assignment in a
condition, float index) and 5 correct changes (loop → `map`, rename and extract, a log line,
a guarded `reduce` written as false-positive bait, type annotations only).

A finding matches a bug when its location overlaps the expected lines (± 2) on the same side,
or its title/summary names the problem (specific keywords). Unmatched findings are false
positives unless their severity is `info`. Investigations are scored as confirmed / refuted /
inconclusive for real bugs and for false positives.

## Results: 2026-12-07, `gemini-3.5-flash-lite` (free tier)

| Measure                                | Result                  |
| -------------------------------------- | ----------------------- |
| Bugs found (recall)                    | **10 / 10 (100%)**      |
| Findings that were real (precision)    | **10 / 11 (91%)**       |
| Correct changes with a false alarm     | **1 / 5**               |
| False-positive bait (guarded `reduce`) | no finding (correct)    |
| Investigations of real bugs            | 2 / 2 confirmed         |
| Investigations of false positives      | 1 / 1 wrongly confirmed |

Per case: every bug case reported exactly one finding, and it matched (severity high, SQL
injection critical). The false alarm: on `clean-logging`, a low-severity "Accessing order.id
without validation or presence check"; its investigation confirmed it, although nothing shown
establishes that `order.id` can be missing (a claim about unshown code, which `investigate-v1`
says must be inconclusive).

The
free tier was "temporarily unavailable" several times, so the set ran in three parts. The
first two parts were recorded from the console (their result files were not written; the
runner now keeps partial results).

## Stage 8.2: why the false confirmation happened, and what changed

**Root cause.** The Phase 8.1 false positive ("Accessing order.id without validation") came
with a verified quote: line 7 really reads `order.id`. Quote verification worked; the logic did
not. The quote proved the access, but the failure needed a second fact, that `cancel` is ever
called with an order without an `id`, which no shown code establishes. `investigate-v1`
accepted any verdict with one verified quote on its side, so a true quote of a harmless line
"confirmed" a hypothetical failure. The review itself made the same leap at confidence "high".

**Changes (ADR-049):**

- `investigate-v2`: the model lists the facts its verdict needs (`reasoning`), each **shown**
  (pointing at a quote) or **assumed**. The server accepts "confirmed" or "refuted" only when
  there is a verified quote on that side, the reasoning is not empty, no step is assumed, and
  every step points at a verified quote; otherwise the verdict is **inconclusive** and the
  limitation names the assumption. The UI shows the steps (Shown / Assumed) and says when the
  AI's verdict was overridden.
- `review-v2`, `review-context-v2`, `review-repo-v2`: the released v1 prompts plus one rule:
  hypotheticals about values the shown code never produces are not findings, and confidence
  "high" means every link is shown.
- Regression tests replay the Phase 8.1 answer (`investigate-finding.test.ts`, "false
  confirmation from Phase 8.1"; `App.investigate.test.tsx`).
- Three cases added: `py-getattr-removed` (a real bug whose trigger _is_ shown: Version A
  handled orders without an id), `clean-typed-property`, `clean-log-local-object`.
- The runner counts its requests against the call cap, never retries, stops
  at the first unavailable or rate-limited answer, and checks the prompt version.

## Results: Stage 8.2, 2026-12-08, `gemini-3.5-flash-lite` (free tier)

| Measure                                  | Phase 8.1 (v1 prompts) | Stage 8.2 (v2 prompts) |
| ---------------------------------------- | ---------------------- | ---------------------- |
| Bugs found (recall)                      | 10 / 10                | **11 / 11**            |
| Findings that were real (precision)      | 10 / 11 (91%)          | **11 / 11 (100%)**     |
| Correct changes with a false alarm       | 1 / 5                  | **0 / 6**              |
| `clean-logging` (the 8.1 false positive) | false alarm            | **no finding**         |
| Investigations of real bugs confirmed    | 2 / 2                  | **7 / 7**              |
| False positives wrongly confirmed        | 1 / 1                  | none to investigate    |

Not measured live: `clean-log-local-object` and the investigations of four real bugs (the
provider rate-limited, then became unavailable, and live evaluation stopped as instructed).
Because v2 produced no false positive, the stricter investigation rule could not be observed
live; it is covered by the regression tests, which replay the Phase 8.1 answer.

About 8 requests were answered "unavailable" or "rate limited" (a runner bug kept
investigating after the first failure for a few requests; fixed).

## Phase 8.5: multi-file and security evaluation, 2026-12-08

The first run made 5 multi-file reviews; the first security review was answered "temporarily
unavailable", and live evaluation stopped at that first unavailable answer, without retrying.

**New cases (31 in total):**

- `--suite multi` (5): a changed return type that a changed caller still adds as a number,
  a renamed field still read by a changed caller, swapped parameters with a changed caller
  keeping the old order, and two correct multi-file refactors (a consistent rename, a constant
  moved into a shared config).
- `--suite security` (10, run with `--focus security`): SQL injection, inverted admin check,
  path traversal, XSS through `innerHTML`, an API key written to the log, `eval` of a request
  body, a removed ownership check (IDOR), and three harmless changes as bait (parameterized
  query refactor, bcrypt refactor, `textContent` kept).
- Scoring now checks, for multi-file bugs, that the finding points at the file where the
  failure shows (as its location, or as a related location when the location is the root
  cause in another involved file) and traces every involved file; for security bugs, that the
  finding names the untrusted source and the risky sink and uses the security category.

**Multi-file results (measured live, `review-multi-v1`, `gemini-3.5-flash-lite`):**

| Measure                                       | Result    |
| --------------------------------------------- | --------- |
| Cross-file bugs found                         | **3 / 3** |
| False positives                               | **0**     |
| Correct multi-file changes with a false alarm | **0 / 2** |
| Findings pointing at the right file           | **3 / 3** |
| Findings tracing every involved file          | **3 / 3** |
| Evidence verified (location and related)      | **3 / 3** |

In `multi-arg-order` the finding was placed at the root cause (the changed `createOrder`
signature in `orders.ts`) with the failing call in `checkout.js` as a verified related location,
as the prompt asks; the first version of the metric counted that as the wrong file and was
corrected. The three answers are kept as recorded replays (`packages/review-eval/src/recorded.ts`),
run through the real pipeline in tests with no AI calls.

**Resumed run, 2026-12-08.** Availability was checked with
`/api/health` (no AI call); the first security review was the one live check, and the run was
set to stop at the first failure without retrying. The provider failed on the eighth request.

**Security results (`--focus security`, `review-v2+security-v1`):**

| Case                           | Kind  | Status                    | Result                                  |
| ------------------------------ | ----- | ------------------------- | --------------------------------------- |
| `ts-auth-inverted`             | bug   | completed                 | found (critical), source and sink named |
| `py-sql-injection`             | bug   | completed                 | found (critical), source and sink named |
| `py-path-traversal`            | bug   | completed                 | found (critical), source and sink named |
| `js-xss-innerhtml`             | bug   | completed                 | found (high), source and sink named     |
| `clean-parameterized-refactor` | clean | completed                 | no finding (correct)                    |
| `sec-secret-logged`            | bug   | completed                 | found (high), source and sink named     |
| `sec-eval-input`               | bug   | completed                 | found (critical), source and sink named |
| `sec-missing-ownership`        | bug   | **failed** (provider 503) | not measured                            |
| `clean-sec-bcrypt`             | clean | **unmeasured**            | run stopped before it                   |
| `clean-sec-textcontent`        | clean | **unmeasured**            | run stopped before it                   |

Measured: 6/6 vulnerabilities found, 0 false positives, 0/1 harmless change with a false alarm;
every finding named its untrusted source and its sink (6/6), used the security category
(6/6), and had verified evidence (6/6). Compared with the general reviews of the same bugs in
Stage 8.2 (SQL injection and the inverted admin check were found there too), the security
focus adds the source-to-sink description and the security category; there was no earlier
security-focus baseline.

**Unmeasured in Stage 8.5:** the general suite (21 cases; the Stage 8.2 baseline of 11/11
recall, 11/11 precision, 0/6 clean false alarms stands), the investigations, and the three
security cases above. The six correct security answers and the three multi-file answers are
kept as recorded replays and run through the real pipeline in tests (no AI calls). No new
failure was observed, so no failure regression test was added.

## Phase 8.5 continued, 2026-12-08: final state

The third run checked `/api/health` (no AI call) and used the first remaining security case as
the one live availability check.

| Run                         | Outcome                                                                  |
| --------------------------- | ------------------------------------------------------------------------ |
| 1. Multi-file suite         | 5 cases completed; the security suite's first request failed (503)       |
| 2. Security suite (resumed) | 7 cases completed; `sec-missing-ownership` failed (503); 2 unmeasured    |
| 3. Remaining security cases | all 3 completed                                                          |
| 4. General suite            | `js-reduce-initial` failed (503); 20 cases unmeasured; live runs stopped |

**Final security results (`--focus security`), all 10 cases completed:** 7/7 vulnerabilities
found (injection, path traversal, XSS, inverted admin check, logged API key, `eval` of input,
removed ownership check), each naming source and sink, in the security category, with verified
evidence; **0/3** harmless changes with a false alarm.

**Final multi-file results:** 3/3 cross-file bugs, 0/2 false alarms, right files 3/3, full
traces 3/3, verified evidence 3/3.

**Unmeasured:** the general suite (21 cases; the Stage 8.2 baseline stands: recall 11/11,
precision 11/11, 0/6 clean false alarms) and all investigations. 10 correct live answers (3
multi-file, 7 security) are replayed through the real pipeline in tests.

## Phase 8.5 general suite, 2026-12-08 (fifth run)

Plan: one availability check, the general suite first, then the harder set, stop at the first
failure.

| Case                | Result                                              |
| ------------------- | --------------------------------------------------- |
| `js-reduce-initial` | found (high; availability check passed)             |
| `ts-off-by-one`     | found (high)                                        |
| `ts-auth-inverted`  | **failed: provider unavailable (503)**; run stopped |
| 18 further cases    | not measured                                        |

Measured: 2/2 bugs found, 0 false positives, evidence verified 2/2, in line with the Stage 8.2
baseline (11/11, 11/11, 0/6). The general re-run is still **not measured** (19 cases left), and
so are the harder set (6 cases; not started) and all
investigations.

### Retries inside the API

While reviewing the retry policy (below) it became clear that, since ADR-022, the Gemini
adapter itself retried 429/5xx/network failures once. The runner never retried, but the API
did: each request that ended in 503 made **2** Gemini calls, and successful requests may
have made a second call that was not recorded (free tier; nothing was charged).

From now on the runner sends `x-ai-auto-retry: off` and refuses any response that reports more
than one provider call, so every request is exactly one Gemini call.

### Sixth run, 2026-12-08 11:34

The availability check
(`ts-auth-inverted`, the first unmeasured case, one call with `x-ai-auto-retry: off`) failed
with 503 and the run stopped. Still
unmeasured: the 19 general cases, the harder set, and investigations.

### Seventh run, 2026-12-08 12:18: the harder set (Stage 8.8)

This run turned to the 6-case harder set (`--suite hard`, one call per request,
verified through `providerCalls`). The availability check passed:

| Case                  | Result                                                                |
| --------------------- | --------------------------------------------------------------------- |
| `hard-cache-mutation` | found (high: cached array returned without a copy; evidence verified) |
| `hard-stale-response` | **failed: provider unavailable (503)**; run stopped                   |
| 4 further cases       | not measured                                                          |

Unmeasured: 19 general cases, 5 harder
cases (including both harmless refactors), and investigations.

### Eighth run, 2026-12-08 12:22

The runner now counts actual provider calls (`providerCalls`, limited by `--max-calls`) next
to API requests. One
availability check for the 5 unmeasured harder cases: `hard-stale-response` failed with 503;
the run stopped.

### Ninth run, 2026-12-08 12:38

One more availability check, 16 minutes later: `hard-stale-response` failed with 503 again.
`hard-stale-response` has failed three times in a row
(503), twice as the first request of a session. That is most likely overload, but it could be
specific to the case, so the next session starts with another case.

### Tenth run, 2026-12-09 05:43 (the 5 harder cases only)

Started with another case, as planned. `hard-pagination-offset`: **found** (high: the offset
skips the first page; evidence verified). `hard-open-redirect`: **failed: provider
unavailable (503)**; the run stopped without retrying. A different case failed this time, so
the earlier `hard-stale-response` failures were most likely overload, not the case.

**Harder set so far: 2/2 bugs found (cache mutation, pagination offset), 0 false positives,
evidence verified 2/2.** Unmeasured: `hard-open-redirect`, `hard-stale-response`, and both
harmless refactors (so false alarms on the harder set are untested).

### Eleventh run, 2026-12-09 10:23 (the 4 remaining harder cases)

Harmless refactors first, as planned:

| Case                         | Result                                                                    |
| ---------------------------- | ------------------------------------------------------------------------- |
| `hard-clean-early-return`    | no false alarm                                                            |
| `hard-clean-parallel-awaits` | no false alarm                                                            |
| `hard-open-redirect`         | found (high; source and sink named; security category; evidence verified) |
| `hard-stale-response`        | **failed: provider unavailable (503)**; run stopped                       |

**Harder set (5 of 6 measured): 3/3 bugs found (cache mutation, pagination offset, open
redirect), 0 false positives, 0/2 harmless refactors with a false alarm, evidence verified
3/3.** `hard-stale-response` has now failed four times (twice as the first request, twice
after successful ones). Overload is still the likeliest cause, but a case-specific provider
error is plausible; it stays unmeasured for now.

## Not yet measured

1. `hard-stale-response` (it has failed four times with 503).
2. The 19 general cases and the Phase 8.5 investigations.
3. Investigations of any false positive via `--investigate-from <results file> --investigate fp`.

## Assessment after Phase 8.5

| Area                        | Evidence                                                                                        | Assessment                                                                                  |
| --------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| General review accuracy     | 8.2: 11/11 recall, 11/11 precision, 0/6 false alarms                                            | Good on small synthetic bugs; not re-measured in 8.5; real code is harder.                  |
| Multi-file reasoning        | 3/3, correct files and traces                                                                   | Good on the cases tried; only 5 cases.                                                      |
| Security review             | 7/7, source and sink always named, 0/3 false alarms                                             | Good on textbook vulnerabilities; subtle ones untested.                                     |
| Investigation reliability   | 7/7 real bugs confirmed (8.2); the 8.1 false confirmation fixed and replayed                    | The verdict rule has not met a live false positive since; small sample.                     |
| Evidence verification       | Code review: a quote counted as verified anywhere in the file, and `}` counted                  | **Weakness, fixed in Stage 8.6** (ADR-052): quotes must be specific and at the cited lines. |
| False-positive pattern      | Only one in all runs: a hypothetical about unshown values (8.1)                                 | Addressed by the v2 prompts and the investigation rule.                                     |
| False-negative pattern      | None observed                                                                                   | Unknown on harder code.                                                                     |
| Reliability                 | The free tier answered "unavailable" or "rate limited" in 6 of 10 runs                          | One automatic retry added (ADR-019 amendment, Stage 8.9); evaluation keeps it off.          |
| Performance and scalability | 10,000-file scan 3–7 s; clicks ≤ 61 ms; Git status 1.4 s; initial bundle 442/500 kB             | Adequate; the bundle budget needs watching.                                                 |
| Accessibility               | axe-core WCAG 2.1 AA audit (Stage 8.7): 4 contrast failures                                     | **Fixed in Stage 8.7** (ADR-053); one Firefox harness crash documented.                     |
| Privacy and security        | e2e checks that excluded, ignored, and unselected content and GitHub tokens never reach the API | Boundaries hold. No authentication or rate limiting: not deployable beyond one machine.     |

**Recommended next priorities, by value:**

1. A harder, realistic evaluation set (real-world bug fixes, longer files, subtle security
   issues) and a re-run of the general suite: the
   current cases no longer separate good from great.
2. Owner decision on reliability: whether the API may retry once, after a delay, when the
   provider is briefly unavailable (changes ADR-019's cost policy).
3. If the product is to be shared beyond one machine: authentication, rate limiting, and a
   hosting design (already listed as deployment blockers).

Not recommended now: dependency-impact analysis (the repository map and multi-file review cover
the measured needs) and more review strategies (no measured gap).

## Caveats

- 15 small synthetic cases measure obvious single-file bugs; real changes are harder.
- One run, one model (the free tier's smallest); results vary between runs and providers.
- Keyword matching is generous; locations decide most matches.

## Next steps

Items 1 and 2 below were done in Stage 8.2; item 3 remains.

1. More cases where the right answer depends on unshown code, and a stricter investigation
   rule for them (e.g. a `confirmed` verdict must quote shown code that establishes the
   unshown part), re-measured before release as `investigate-v2`.
2. A low-severity speculation filter in a future review prompt version, measured on the
   clean cases.
3. Repeat runs to measure variance; then the same set on the default Anthropic model.
