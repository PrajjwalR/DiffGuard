/**
 * Runs the evaluation set against a running local API and prints precision,
 * recall, and investigation outcomes. Every review and investigation is a
 * real AI call, so the runner refuses any provider other than Gemini (which
 * has a free tier) unless `--allow-provider` is given, and a hard call cap
 * (`--max-calls`) applies.
 *
 *   pnpm --filter @ai-code-reviewer/review-eval eval -- --ledger my-run --max-calls 36
 *   options: --api http://127.0.0.1:3001  --only id1,id2  --no-investigate  --allow-provider
 *            --focus security  --expect-version v2  --suite general|multi|security|hard
 *            --investigate fp  --max-investigations N  --investigate-from <results file>
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  healthResponseSchema,
  investigationResultSchema,
  reviewResultSchema,
} from '@ai-code-reviewer/shared';
import type { InvestigationResult, ReviewResult } from '@ai-code-reviewer/shared';
import { EVAL_CASES, suitesOf } from './cases.js';
import type { EvalSuite } from './cases.js';
import { scoreCase, summarize } from './score.js';
import type { CaseScore, InvestigationOutcome } from './score.js';

const args = process.argv.slice(2);
const option = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const api = option('--api') ?? 'http://127.0.0.1:3001';
const maxCalls = Number(option('--max-calls') ?? '36');
const only = option('--only')?.split(',');
const investigate = !args.includes('--no-investigate');
/** `fp`: investigate only false positives (the cheapest check of the verdict rule). */
const investigateWhich = option('--investigate') === 'fp' ? 'fp' : 'all';
const maxInvestigations = Number(option('--max-investigations') ?? '1000');
const suite = (option('--suite') ?? 'general') as EvalSuite;
/** Investigate the findings of a saved run instead of reviewing (false positives first). */
const investigateFrom = option('--investigate-from');
/** `--focus security` runs every case as a security-focused review (Stage 8.4). */
const focus = option('--focus') === 'security' ? ('security' as const) : null;
/** e.g. `v2`: stop if the API answers with another prompt version (a stale server). */
const expected = option('--expect-version');
/** A named budget shared by several runs, e.g. one per batch of runs. */
const ledgerName = option('--ledger') ?? 'default';
const ledgerFile = join(import.meta.dirname, '..', 'results', 'ledger.json');

/**
 * Every request is one provider call (automatic retries are off for
 * evaluation, ADR-019), counted before it is sent and stored in a ledger, so a
 * budget spans runs. `providerCalls` is the conservative count of actual
 * calls; `--max-calls` limits it. Other fields (notes) are kept.
 */
interface LedgerEntry {
  requests: number;
  /** Actual provider calls, conservatively (older runs could not see API-side retries). */
  providerCalls?: number;
  /** Pre-2026-12-08 name of `providerCalls`. */
  knownProviderCallsAtLeast?: number;
  note?: string;
  updated: string;
}
type Ledger = Record<string, LedgerEntry>;
const readLedger = (): Ledger => {
  try {
    return JSON.parse(readFileSync(ledgerFile, 'utf8')) as Ledger;
  } catch {
    return {};
  }
};
const initial = readLedger()[ledgerName];
let requestsMade = initial?.requests ?? 0;
let callsMade = initial?.providerCalls ?? initial?.knownProviderCallsAtLeast ?? requestsMade;
const record = () => {
  const ledger = readLedger();
  const { knownProviderCallsAtLeast: _old, ...kept } = ledger[ledgerName] ?? { updated: '' };
  ledger[ledgerName] = {
    ...kept,
    requests: requestsMade,
    providerCalls: callsMade,
    updated: new Date().toISOString(),
  };
  mkdirSync(dirname(ledgerFile), { recursive: true });
  writeFileSync(ledgerFile, JSON.stringify(ledger, null, 2));
};

const canSpend = () => callsMade + 1 <= maxCalls;

/**
 * One request and exactly one provider call: the API's automatic retry is
 * turned off for evaluation (ADR-019), so an unavailable provider or an
 * exhausted quota stops the run and the ledger counts real calls.
 */
async function post<T>(path: string, body: unknown, parse: (value: unknown) => T): Promise<T> {
  requestsMade++;
  callsMade++;
  record();
  const response = await fetch(`${api}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ai-auto-retry': 'off' },
    body: JSON.stringify(body),
  });
  const json: unknown = await response.json();
  if (!response.ok) throw new Error(`${path} failed (${response.status}): ${JSON.stringify(json)}`);
  const calls = providerCallsOf(json);
  if (calls !== 1) {
    throw new Error(
      `${path} reported ${String(calls)} provider calls; the API must honour x-ai-auto-retry: off (restart it with the current code)`,
    );
  }
  return parse(json);
}

/** `metadata.providerCalls` of a review or investigation response, if present. */
function providerCallsOf(json: unknown): number | undefined {
  if (typeof json !== 'object' || json === null || !('metadata' in json)) return undefined;
  const { metadata } = json;
  if (typeof metadata !== 'object' || metadata === null || !('providerCalls' in metadata)) {
    return undefined;
  }
  const { providerCalls } = metadata;
  return typeof providerCalls === 'number' ? providerCalls : undefined;
}

async function main() {
  const health = healthResponseSchema.parse(await (await fetch(`${api}/api/health`)).json());
  const provider = health.ai?.provider ?? 'none';
  if (!health.ai?.configured) throw new Error('The API has no AI provider configured.');
  if (provider !== 'gemini' && !args.includes('--allow-provider')) {
    throw new Error(
      `The API uses "${provider}". Only the Gemini free tier is approved for evaluation runs.`,
    );
  }
  console.log(
    `Provider ${provider} · model ${health.ai.model} · budget ${maxCalls} provider calls in ledger "${ledgerName}" (${callsMade} used)`,
  );

  const saved = investigateFrom
    ? (JSON.parse(readFileSync(investigateFrom, 'utf8')) as {
        reviews: { caseId: string; result: unknown }[];
      })
    : null;
  const cases = EVAL_CASES.filter((c) =>
    saved
      ? saved.reviews.some((review) => review.caseId === c.id) && (!only || only.includes(c.id))
      : only
        ? only.includes(c.id)
        : suitesOf(c).includes(suite),
  );
  // `--only` runs the cases in the order given, so a session can choose its first request.
  if (only) cases.sort((a, b) => only.indexOf(a.id) - only.indexOf(b.id));
  console.log(
    saved
      ? `Investigating findings saved in ${investigateFrom} · ${cases.length} cases`
      : `Suite ${suite}${focus ? ` · focus ${focus}` : ''} · ${cases.length} cases`,
  );
  /** Cases not measured because the run stopped: reported, never skipped silently. */
  const unmeasured: string[] = [];
  let failure: { caseId: string; error: string } | null = null;
  const scores: CaseScore[] = [];
  const reviews: { caseId: string; result: ReviewResult }[] = [];
  const investigations: {
    caseId: string;
    findingId: string;
    real: boolean;
    result: InvestigationResult;
  }[] = [];

  for (const savedReview of saved?.reviews ?? []) {
    const evalCase = cases.find((c) => c.id === savedReview.caseId);
    if (!evalCase) continue;
    const result = reviewResultSchema.parse(savedReview.result);
    scores.push(scoreCase(evalCase, result));
    reviews.push({ caseId: evalCase.id, result });
  }

  for (const [index, evalCase] of (saved ? [] : cases).entries()) {
    const stop = (reason: string) => {
      unmeasured.push(...cases.slice(index + 1).map((c) => c.id));
      console.log(reason);
    };
    if (!canSpend()) {
      unmeasured.push(...cases.slice(index).map((c) => c.id));
      console.log(`Budget reached before ${evalCase.id}; stopping.`);
      break;
    }
    let result: ReviewResult;
    try {
      const body = focus ? { ...evalCase.review, focus } : evalCase.review;
      result = await post('/api/review', body, (value) => reviewResultSchema.parse(value));
    } catch (error) {
      // Keep what was measured; the remaining cases can be run later with --only.
      const message = error instanceof Error ? error.message : String(error);
      failure = { caseId: evalCase.id, error: message };
      stop(`FAILED ${evalCase.id}: ${message}`);
      break;
    }
    if (expected && !result.metadata.promptVersion?.endsWith(`-${expected}`)) {
      failure = { caseId: evalCase.id, error: `prompt ${result.metadata.promptVersion ?? 'none'}` };
      stop(
        `Unexpected prompt ${result.metadata.promptVersion ?? 'none'}; stopping (restart the API).`,
      );
      break;
    }
    const score = scoreCase(evalCase, result);
    scores.push(score);
    reviews.push({ caseId: evalCase.id, result });
    const verdict =
      evalCase.kind === 'clean'
        ? score.falsePositives.length === 0
          ? 'ok (no false alarm)'
          : `FALSE ALARM ×${score.falsePositives.length}`
        : `${Object.keys(score.found).length}/${evalCase.bugs.length} found${score.falsePositives.length ? `, ${score.falsePositives.length} extra` : ''}`;
    console.log(
      `${evalCase.id.padEnd(28)} ${verdict}  [${result.findings.map((f) => `${f.id} ${f.severity}: ${f.title}`).join(' | ')}]`,
    );
  }

  if (investigate) {
    // Any failure ends all investigations: no further requests to an unavailable provider.
    // False positives first: they test the verdict rule; then real findings.
    const candidates = reviews
      .flatMap(({ caseId, result }) => {
        const score = scores.find((s) => s.caseId === caseId);
        const real = new Set(Object.values(score?.found ?? {}));
        return result.findings
          .filter((finding) => finding.severity !== 'info')
          .map((finding) => ({ caseId, finding, isReal: real.has(finding.id) }));
      })
      .filter((candidate) => investigateWhich === 'all' || !candidate.isReal)
      .sort((a, b) => Number(a.isReal) - Number(b.isReal));
    investigations: for (const { caseId, finding } of candidates) {
      const score = scores.find((s) => s.caseId === caseId);
      const evalCase = cases.find((c) => c.id === caseId);
      if (!score || !evalCase) continue;
      const real = new Set(Object.values(score.found));
      {
        if (investigations.length >= maxInvestigations) break investigations;
        if (!canSpend()) break investigations;
        let outcome: InvestigationResult;
        try {
          outcome = await post('/api/investigate', { review: evalCase.review, finding }, (value) =>
            investigationResultSchema.parse(value),
          );
        } catch (error) {
          console.log(
            `Stopped investigating: ${error instanceof Error ? error.message : String(error)}`,
          );
          break investigations;
        }
        if (expected && !outcome.metadata.promptVersion.endsWith(`-${expected}`)) {
          console.log(`Unexpected prompt ${outcome.metadata.promptVersion}; stopping.`);
          break investigations;
        }
        investigations.push({
          caseId,
          findingId: finding.id,
          real: real.has(finding.id),
          result: outcome,
        });
        console.log(
          `  investigate ${caseId}/${finding.id} (${real.has(finding.id) ? 'real' : 'false positive'}): ${outcome.verdict}`,
        );
      }
    }
  }

  const outcomes: InvestigationOutcome[] = investigations.map((item) => ({
    caseId: item.caseId,
    findingId: item.findingId,
    real: item.real,
    verdict: item.result.verdict,
  }));
  const summary = summarize(scores, outcomes);
  const pct = (value: number | null) => (value === null ? 'n/a' : `${Math.round(value * 100)}%`);
  console.log(
    `\nCases ${summary.cases} · precision ${pct(summary.precision)} · recall ${pct(summary.recall)} · TP ${summary.truePositives} FP ${summary.falsePositives} FN ${summary.falseNegatives}`,
  );
  console.log(
    `Clean changes with a false alarm: ${summary.cleanFalseAlarms}/${summary.cleanCases}`,
  );
  const share = ([yes, all]: [number, number]) => (all === 0 ? 'n/a' : `${yes}/${all}`);
  console.log(
    `Quality of matched findings: right file ${share(summary.quality.fileCorrect)}, cross-file trace ${share(summary.quality.crossFileComplete)}, source and sink named ${share(summary.quality.sourceAndSink)}, security category ${share(summary.quality.securityCategory)}, evidence verified ${share(summary.quality.evidenceVerified)}`,
  );
  const inv = summary.investigations;
  console.log(
    `Investigations ${inv.total}: real confirmed ${inv.realConfirmed}, real refuted ${inv.realRefuted}, false refuted ${inv.falseRefuted}, false confirmed ${inv.falseConfirmed}, inconclusive ${inv.inconclusive}`,
  );
  if (failure) console.log(`Failed: ${failure.caseId} (${failure.error})`);
  if (unmeasured.length > 0) console.log(`Not measured: ${unmeasured.join(', ')}`);
  console.log(
    `Provider calls in ledger "${ledgerName}": ${callsMade}/${maxCalls} (${requestsMade} requests)`,
  );

  const dir = join(import.meta.dirname, '..', 'results');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `eval-${new Date().toISOString().replaceAll(':', '-')}.json`);
  writeFileSync(
    file,
    JSON.stringify(
      {
        provider,
        model: health.ai.model,
        suite,
        focus,
        summary,
        scores,
        reviews,
        investigations,
        failure,
        unmeasured,
      },
      null,
      2,
    ),
  );
  console.log(`Details: ${file}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
