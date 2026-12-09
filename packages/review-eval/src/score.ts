import type { InvestigationVerdict, ReviewFinding, ReviewResult } from '@ai-code-reviewer/shared';
import type { EvalCase, ExpectedBug } from './cases.js';

/** Lines of slack when matching a finding's location to an expected bug. */
export const LINE_TOLERANCE = 2;

const norm = (path: string | null | undefined) =>
  (path ?? '').trim().replace(/^\.\//, '').toLowerCase();

/** The files a finding points at: its location first, then related locations. */
const locationsOf = (finding: ReviewFinding) => [
  { fileName: finding.fileName, location: finding.location },
  ...finding.related.map((related) => ({ fileName: related.fileName, location: related.location })),
];

/**
 * Whether `finding` reports `bug`: overlapping lines on the same side (in a
 * multi-file case, in the bug's file, at the finding's location or a related
 * one), or a specific keyword (in a multi-file case, only if the finding
 * involves one of the bug's files).
 */
export function findingMatches(finding: ReviewFinding, bug: ExpectedBug): boolean {
  const candidates = bug.file
    ? locationsOf(finding).filter(({ fileName }) => norm(fileName) === norm(bug.file))
    : [{ fileName: finding.fileName, location: finding.location }];
  const [start, end] = bug.lines;
  const byLines = candidates.some(
    ({ location }) =>
      location.precision === 'exact' &&
      location.side === bug.side &&
      location.startLine <= end + LINE_TOLERANCE &&
      location.endLine >= start - LINE_TOLERANCE,
  );
  if (byLines) return true;
  const involved = new Set(locationsOf(finding).map(({ fileName }) => norm(fileName)));
  const relevantFile =
    !bug.file || [bug.file, ...(bug.files ?? [])].some((file) => involved.has(norm(file)));
  const text = `${finding.title} ${finding.summary}`.toLowerCase();
  return relevantFile && bug.keywords.some((keyword) => text.includes(keyword.toLowerCase()));
}

/** How well a matched finding describes its bug. `null`: not applicable to this bug. */
export interface MatchQuality {
  /**
   * The finding points at the file where the failure shows: as its location, or
   * as a related location when its location is the root cause in another of
   * the defect's files (the prompts ask for one finding at the root cause).
   */
  fileCorrect: boolean | null;
  /** Every file the defect involves appears among the finding's locations. */
  crossFileComplete: boolean | null;
  /** The finding's text names both the untrusted input and the risky operation. */
  sourceAndSink: boolean | null;
  /** The finding is categorized as a security defect (security cases). */
  securityCategory: boolean | null;
  evidenceVerified: boolean;
}

export function matchQuality(finding: ReviewFinding, bug: ExpectedBug): MatchQuality {
  const involved = new Set(locationsOf(finding).map(({ fileName }) => norm(fileName)));
  const text = [
    finding.title,
    finding.summary,
    finding.explanation,
    finding.trigger,
    finding.evidence,
  ]
    .join(' ')
    .toLowerCase();
  const security = bug.source !== undefined || bug.sink !== undefined;
  const has = (words: readonly string[] | undefined) =>
    (words ?? []).some((word) => text.includes(word.toLowerCase()));
  return {
    fileCorrect: bug.file
      ? norm(finding.fileName) === norm(bug.file) ||
        (involved.has(norm(bug.file)) &&
          (bug.files ?? []).some((file) => norm(file) === norm(finding.fileName)))
      : null,
    crossFileComplete: bug.files ? bug.files.every((file) => involved.has(norm(file))) : null,
    sourceAndSink: security ? has(bug.source) && has(bug.sink) : null,
    securityCategory: security ? finding.category === 'security' : null,
    evidenceVerified:
      finding.evidenceVerified && finding.related.every((related) => related.evidenceVerified),
  };
}

export interface CaseScore {
  caseId: string;
  kind: EvalCase['kind'];
  /** Expected bug id → finding id that reported it. */
  found: Record<string, string>;
  /** Expected bug id → how well its finding describes it. */
  quality: Record<string, MatchQuality>;
  missed: string[];
  /** Findings (not `info`) that match no expected bug. */
  falsePositives: string[];
  /** `info` findings that match nothing: reported, not counted against precision. */
  infoOnly: string[];
}

/** Scores one review against its case. Each finding counts for at most one bug. */
export function scoreCase(evalCase: EvalCase, result: ReviewResult): CaseScore {
  const found: Record<string, string> = {};
  const quality: Record<string, MatchQuality> = {};
  const used = new Set<string>();
  for (const bug of evalCase.bugs) {
    const finding = result.findings.find((f) => !used.has(f.id) && findingMatches(f, bug));
    if (finding) {
      found[bug.id] = finding.id;
      quality[bug.id] = matchQuality(finding, bug);
      used.add(finding.id);
    }
  }
  const unmatched = result.findings.filter((finding) => !used.has(finding.id));
  return {
    caseId: evalCase.id,
    kind: evalCase.kind,
    found,
    quality,
    missed: evalCase.bugs.filter((bug) => !(bug.id in found)).map((bug) => bug.id),
    falsePositives: unmatched.filter((f) => f.severity !== 'info').map((f) => f.id),
    infoOnly: unmatched.filter((f) => f.severity === 'info').map((f) => f.id),
  };
}

export interface InvestigationOutcome {
  caseId: string;
  findingId: string;
  /** Whether the finding was a real bug (true positive) or a false positive. */
  real: boolean;
  verdict: InvestigationVerdict;
}

export interface Summary {
  cases: number;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  /** null when there were no findings at all. */
  precision: number | null;
  recall: number | null;
  /** Clean changes that got at least one (non-info) finding. */
  cleanFalseAlarms: number;
  cleanCases: number;
  /** Over matched findings where the measure applies: `[yes, applicable]`. */
  quality: {
    fileCorrect: [number, number];
    crossFileComplete: [number, number];
    sourceAndSink: [number, number];
    securityCategory: [number, number];
    evidenceVerified: [number, number];
  };
  investigations: {
    total: number;
    /** Real bugs the investigation confirmed / wrongly refuted. */
    realConfirmed: number;
    realRefuted: number;
    /** False positives the investigation refuted / wrongly confirmed. */
    falseRefuted: number;
    falseConfirmed: number;
    inconclusive: number;
  };
}

const ratio = (numerator: number, denominator: number) =>
  denominator === 0 ? null : numerator / denominator;

function tally(scores: readonly CaseScore[], key: keyof MatchQuality): [number, number] {
  const values = scores
    .flatMap((score) => Object.values(score.quality))
    .map((quality) => quality[key])
    .filter((value): value is boolean => value !== null);
  return [values.filter(Boolean).length, values.length];
}

export function summarize(
  scores: readonly CaseScore[],
  investigations: readonly InvestigationOutcome[] = [],
): Summary {
  const truePositives = scores.reduce((sum, score) => sum + Object.keys(score.found).length, 0);
  const falsePositives = scores.reduce((sum, score) => sum + score.falsePositives.length, 0);
  const falseNegatives = scores.reduce((sum, score) => sum + score.missed.length, 0);
  const clean = scores.filter((score) => score.kind === 'clean');
  const count = (real: boolean, verdict: InvestigationVerdict) =>
    investigations.filter((item) => item.real === real && item.verdict === verdict).length;
  return {
    cases: scores.length,
    truePositives,
    falsePositives,
    falseNegatives,
    precision: ratio(truePositives, truePositives + falsePositives),
    recall: ratio(truePositives, truePositives + falseNegatives),
    cleanFalseAlarms: clean.filter((score) => score.falsePositives.length > 0).length,
    cleanCases: clean.length,
    quality: {
      fileCorrect: tally(scores, 'fileCorrect'),
      crossFileComplete: tally(scores, 'crossFileComplete'),
      sourceAndSink: tally(scores, 'sourceAndSink'),
      securityCategory: tally(scores, 'securityCategory'),
      evidenceVerified: tally(scores, 'evidenceVerified'),
    },
    investigations: {
      total: investigations.length,
      realConfirmed: count(true, 'confirmed'),
      realRefuted: count(true, 'refuted'),
      falseRefuted: count(false, 'refuted'),
      falseConfirmed: count(false, 'confirmed'),
      inconclusive: investigations.filter((item) => item.verdict === 'inconclusive').length,
    },
  };
}
