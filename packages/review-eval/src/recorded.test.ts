import { reviewChange } from '@ai-code-reviewer/review-engine';
import type { AiProvider } from '@ai-code-reviewer/review-engine';
import { reviewRequestSchema } from '@ai-code-reviewer/shared';
import { describe, expect, it } from 'vitest';
import { EVAL_CASES } from './cases.js';
import { RECORDED_MULTI, RECORDED_SECURITY } from './recorded.js';
import { scoreCase } from './score.js';

const replaying = (output: unknown): AiProvider => ({
  name: 'replay',
  model: 'recorded',
  generateStructured: () => Promise.resolve({ output, model: 'recorded' }),
});

describe('recorded live answers, replayed through the real pipeline (no AI calls)', () => {
  it.each(RECORDED_MULTI.map((answer) => [answer.caseId, answer] as const))(
    '%s: the cross-file finding survives validation, in the right files, with verified evidence',
    async (caseId, answer) => {
      const evalCase = EVAL_CASES.find((c) => c.id === caseId);
      if (!evalCase) throw new Error(`no case ${caseId}`);
      const result = await reviewChange(reviewRequestSchema.parse(evalCase.review), {
        provider: replaying(answer.output),
      });
      expect(result.metadata.promptVersion).toBe('review-multi-v1');
      expect(result.metadata.discardedFindings).toBe(0);
      const score = scoreCase(evalCase, result);
      expect(score.missed).toEqual([]);
      expect(score.falsePositives).toEqual([]);
      for (const quality of Object.values(score.quality)) {
        expect(quality).toMatchObject({
          fileCorrect: true,
          crossFileComplete: true,
          evidenceVerified: true,
        });
      }
      expect(result.findings[0]?.origin).toBe('cross_file');
    },
  );
});

describe('recorded security-focused answers (Stage 8.5)', () => {
  it.each(RECORDED_SECURITY.map((answer) => [answer.caseId, answer] as const))(
    '%s: found, with source and sink named, security category, and verified evidence',
    async (caseId, answer) => {
      const evalCase = EVAL_CASES.find((c) => c.id === caseId);
      if (!evalCase) throw new Error(`no case ${caseId}`);
      const result = await reviewChange(
        reviewRequestSchema.parse({ ...evalCase.review, focus: 'security' }),
        { provider: replaying(answer.output) },
      );
      expect(result.metadata.promptVersion).toBe('review-v2+security-v1');
      expect(result.metadata.discardedFindings).toBe(0);
      const score = scoreCase(evalCase, result);
      expect(score.missed).toEqual([]);
      expect(score.falsePositives).toEqual([]);
      for (const quality of Object.values(score.quality)) {
        expect(quality).toMatchObject({
          sourceAndSink: true,
          securityCategory: true,
          evidenceVerified: true,
        });
      }
    },
  );
});
