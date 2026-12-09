import { reviewRequestSchema } from '@ai-code-reviewer/shared';
import type { ReviewFinding, ReviewResult } from '@ai-code-reviewer/shared';
import { describe, expect, it } from 'vitest';
import { EVAL_CASES } from './cases.js';
import type { EvalCase } from './cases.js';
import { findingMatches, matchQuality, scoreCase, summarize } from './score.js';

const finding = (overrides: Partial<ReviewFinding>): ReviewFinding => ({
  id: 'F1',
  title: 'Something',
  severity: 'medium',
  category: 'logic',
  summary: 'Summary.',
  explanation: 'x',
  whyIncorrect: 'x',
  trigger: 'x',
  impact: 'x',
  fileName: 'a.ts',
  location: { precision: 'exact', side: 'modified', startLine: 2, endLine: 2 },
  evidence: 'x',
  evidenceVerified: true,
  remediation: 'x',
  confidence: 'high',
  origin: 'changed_file',
  related: [],
  ...overrides,
});

const result = (findings: ReviewFinding[]) => ({ findings }) as unknown as ReviewResult;

const BUG_CASE: EvalCase = {
  id: 'case',
  title: 'case',
  kind: 'bug',
  review: { original: 'a\n', modified: 'b\n' },
  bugs: [{ id: 'b1', side: 'modified', lines: [10, 11], keywords: ['initial value'] }],
};

describe('eval cases', () => {
  it('are valid review requests with unique ids, and bug cases have bugs', () => {
    expect(new Set(EVAL_CASES.map((c) => c.id)).size).toBe(EVAL_CASES.length);
    for (const evalCase of EVAL_CASES) {
      expect(reviewRequestSchema.safeParse(evalCase.review).success).toBe(true);
      expect(evalCase.bugs.length > 0).toBe(evalCase.kind === 'bug');
      const changes = [
        { fileName: evalCase.review.fileName ?? '', ...evalCase.review },
        ...(evalCase.review.additionalChanges ?? []),
      ];
      for (const bug of evalCase.bugs) {
        const change = bug.file ? changes.find((c) => c.fileName === bug.file) : changes[0];
        expect(change, `${evalCase.id}: ${bug.file ?? ''} is a changed file`).toBeDefined();
        for (const file of bug.files ?? []) {
          expect(changes.map((c) => c.fileName)).toContain(file);
        }
        const text = bug.side === 'modified' ? change?.modified : change?.original;
        expect(bug.lines[1]).toBeLessThanOrEqual((text ?? '').split('\n').length - 1);
      }
    }
  });
});

describe('findingMatches', () => {
  const bug = BUG_CASE.bugs[0]!;
  it('matches overlapping lines on the same side, within two lines', () => {
    expect(
      findingMatches(
        finding({ location: { precision: 'exact', side: 'modified', startLine: 12, endLine: 13 } }),
        bug,
      ),
    ).toBe(true);
    expect(
      findingMatches(
        finding({ location: { precision: 'exact', side: 'modified', startLine: 14, endLine: 14 } }),
        bug,
      ),
    ).toBe(false);
    expect(
      findingMatches(
        finding({ location: { precision: 'exact', side: 'original', startLine: 10, endLine: 10 } }),
        bug,
      ),
    ).toBe(false);
  });
  it('matches a specific keyword when the location is missing or elsewhere', () => {
    expect(
      findingMatches(
        finding({
          title: 'reduce lost its Initial Value',
          location: { precision: 'unavailable', side: null },
        }),
        bug,
      ),
    ).toBe(true);
  });
});

describe('scoreCase and summarize', () => {
  it('counts found, missed, false positives, and info separately', () => {
    const score = scoreCase(
      BUG_CASE,
      result([
        finding({
          id: 'F1',
          location: { precision: 'exact', side: 'modified', startLine: 10, endLine: 10 },
        }),
        finding({
          id: 'F2',
          location: { precision: 'exact', side: 'modified', startLine: 11, endLine: 11 },
        }),
        finding({
          id: 'F3',
          severity: 'info',
          location: { precision: 'exact', side: 'modified', startLine: 40, endLine: 40 },
        }),
      ]),
    );
    // One bug is matched once; the second matching finding is a duplicate, counted as a false positive.
    expect(score).toEqual({
      caseId: 'case',
      kind: 'bug',
      found: { b1: 'F1' },
      quality: {
        b1: {
          fileCorrect: null,
          crossFileComplete: null,
          sourceAndSink: null,
          securityCategory: null,
          evidenceVerified: true,
        },
      },
      missed: [],
      falsePositives: ['F2'],
      infoOnly: ['F3'],
    });
    const clean = scoreCase(
      { ...BUG_CASE, id: 'clean', kind: 'clean', bugs: [] },
      result([finding({})]),
    );
    const missed = scoreCase(BUG_CASE, result([]));
    const summary = summarize(
      [score, clean, missed],
      [
        { caseId: 'case', findingId: 'F1', real: true, verdict: 'confirmed' },
        { caseId: 'clean', findingId: 'F1', real: false, verdict: 'refuted' },
        { caseId: 'case', findingId: 'F2', real: false, verdict: 'inconclusive' },
      ],
    );
    expect(summary).toMatchObject({
      truePositives: 1,
      falsePositives: 2,
      falseNegatives: 1,
      precision: 1 / 3,
      recall: 0.5,
      cleanFalseAlarms: 1,
      cleanCases: 1,
      investigations: {
        total: 3,
        realConfirmed: 1,
        falseRefuted: 1,
        inconclusive: 1,
        realRefuted: 0,
        falseConfirmed: 0,
      },
    });
  });
});

describe('multi-file and security scoring (Phase 8.5)', () => {
  const multiBug = {
    id: 'type',
    side: 'modified' as const,
    lines: [2, 2] as const,
    keywords: ['concatenat'],
    file: 'src/cart.ts',
    files: ['src/cart.ts', 'src/price.ts'],
  };
  const at = (fileName: string, line: number) => ({
    fileName,
    location: {
      precision: 'exact' as const,
      side: 'modified' as const,
      startLine: line,
      endLine: line,
    },
  });

  it('needs the right file in a multi-file case, and records the cross-file trace', () => {
    // Right lines, wrong file: no match.
    expect(findingMatches(finding({ ...at('src/price.ts', 2) }), multiBug)).toBe(false);
    // The bug's lines appear as a related location: a match, but not in the right file.
    const viaRelated = finding({
      ...at('src/price.ts', 1),
      related: [
        { ...at('src/cart.ts', 2), relationship: 'r', evidence: 'x', evidenceVerified: true },
      ],
    });
    expect(findingMatches(viaRelated, multiBug)).toBe(true);
    const score = scoreCase({ ...BUG_CASE, bugs: [multiBug] }, result([viaRelated]));
    // Root cause in price.ts, failure site in cart.ts as a related location: correct files.
    expect(score.quality.type).toMatchObject({ fileCorrect: true, crossFileComplete: true });
    // A location in an unrelated file is not.
    const elsewhere = finding({
      ...at('src/other.ts', 1),
      related: [
        { ...at('src/cart.ts', 2), relationship: 'r', evidence: 'x', evidenceVerified: true },
      ],
    });
    expect(matchQuality(elsewhere, multiBug)).toMatchObject({
      fileCorrect: false,
      crossFileComplete: false,
    });
    // A keyword alone counts only if the finding involves one of the bug's files.
    expect(
      findingMatches(finding({ title: 'Concatenates', ...at('src/other.ts', 9) }), multiBug),
    ).toBe(false);
  });

  it('checks that a security finding names the source and the sink', () => {
    const bug = {
      id: 'sqli',
      side: 'modified' as const,
      lines: [3, 3] as const,
      keywords: ['injection'],
      source: ['email'],
      sink: ['execute', 'query'],
    };
    const named = finding({
      category: 'security',
      summary: 'The email parameter reaches cur.execute unescaped.',
      location: { precision: 'exact', side: 'modified', startLine: 3, endLine: 3 },
    });
    expect(matchQuality(named, bug)).toMatchObject({ sourceAndSink: true, securityCategory: true });
    const vague = finding({
      category: 'logic',
      summary: 'Unsafe query.',
      location: { precision: 'exact', side: 'modified', startLine: 3, endLine: 3 },
    });
    expect(matchQuality(vague, bug)).toMatchObject({
      sourceAndSink: false,
      securityCategory: false,
    });
  });
});
