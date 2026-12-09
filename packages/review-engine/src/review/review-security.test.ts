import { reviewRequestSchema, reviewResultSchema } from '@ai-code-reviewer/shared';
import { describe, expect, it } from 'vitest';
import { fakeProvider, modelFinding } from '../test/fake-provider.js';
import { reviewContextPromptV2, reviewPromptV2, reviewRepoPromptV2 } from './prompts/index.js';
import { reviewMultiPromptV1 } from './prompts/review-multi-v1.js';
import { SECURITY_FOCUS_RULE, withSecurityFocus } from './prompts/security-focus.js';
import { reviewChange } from './review-change.js';

const ORIGINAL =
  'def find(conn, email):\n    return conn.execute("SELECT * FROM u WHERE e = %s", (email,))\n';
const MODIFIED =
  'def find(conn, email):\n    return conn.execute(f"SELECT * FROM u WHERE e = \'{email}\'")\n';

const output = (findings: unknown[] = []) => ({
  overallAssessment: 'The query is built from input.',
  majorRisk: null,
  findings,
});

describe('security-focused review (Stage 8.4)', () => {
  it('adds the security rule before Severity in every review prompt', () => {
    for (const system of [
      reviewPromptV2.system,
      reviewContextPromptV2.system,
      reviewRepoPromptV2.system,
      reviewMultiPromptV1.system,
    ]) {
      const focused = withSecurityFocus(system);
      expect(focused.replace(SECURITY_FOCUS_RULE, '')).toBe(system);
      expect(focused.indexOf(SECURITY_FOCUS_RULE)).toBeLessThan(focused.indexOf('## Severity'));
    }
    expect(SECURITY_FOCUS_RULE).toMatch(/name the untrusted source and the sensitive sink/);
    expect(SECURITY_FOCUS_RULE).toMatch(/do not report other bugs in this review/);
  });

  it('sends the focused prompt, records the focus, and says what was not looked for', async () => {
    const { provider, requests } = fakeProvider(() =>
      Promise.resolve(
        output([
          modelFinding({
            title: 'SQL injection through email',
            category: 'security',
            severity: 'critical',
            location: { side: 'modified', startLine: 2, endLine: 2 },
            evidence: `    return conn.execute(f"SELECT * FROM u WHERE e = '{email}'")`,
          }),
        ]),
      ),
    );
    const result = await reviewChange(
      reviewRequestSchema.parse({
        original: ORIGINAL,
        modified: MODIFIED,
        fileName: 'app/u.py',
        focus: 'security',
      }),
      { provider },
    );
    expect(requests[0]?.system).toContain(SECURITY_FOCUS_RULE);
    expect(reviewResultSchema.parse(result)).toEqual(result);
    expect(result.metadata).toMatchObject({
      focus: 'security',
      promptVersion: 'review-v2+security-v1',
    });
    expect(result.metadata.limitations[0]).toMatch(
      /^Security-focused review: only security defects/,
    );
    expect(result.findings[0]?.category).toBe('security');
  });

  it('applies to multi-file reviews, and leaves general reviews unchanged', async () => {
    const { provider, requests } = fakeProvider(() =>
      Promise.resolve({ ...output(), missingContext: [] }),
    );
    const multi = await reviewChange(
      reviewRequestSchema.parse({
        original: ORIGINAL,
        modified: MODIFIED,
        fileName: 'app/u.py',
        focus: 'security',
        additionalChanges: [{ fileName: 'app/v.py', original: 'a = 1\n', modified: 'a = 2\n' }],
      }),
      { provider },
    );
    expect(multi.metadata.promptVersion).toBe('review-multi-v1+security-v1');

    const general = await reviewChange(
      reviewRequestSchema.parse({ original: ORIGINAL, modified: MODIFIED, fileName: 'app/u.py' }),
      { provider: fakeProvider(() => Promise.resolve(output())).provider },
    );
    expect(general.metadata).toMatchObject({ focus: 'general', promptVersion: 'review-v2' });
    expect(requests[0]?.system).toContain('## Security focus');
  });
});
