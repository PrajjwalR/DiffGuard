import { describe, expect, it } from 'vitest';
import { reviewContextPromptV1 } from './review-context-v1.js';
import { reviewRepoPromptV1 } from './review-repo-v1.js';
import { reviewPromptV1 } from './review-v1.js';
import {
  HYPOTHETICALS_RULE,
  reviewContextPromptV2,
  reviewPromptV2,
  reviewRepoPromptV2,
} from './review-v2.js';
import {
  CURRENT_CONTEXT_REVIEW_PROMPT,
  CURRENT_REPO_REVIEW_PROMPT,
  CURRENT_REVIEW_PROMPT,
} from './index.js';

describe('review v2 prompts (Phase 8.2)', () => {
  const pairs = [
    [reviewPromptV1, reviewPromptV2, 'review-v2'],
    [reviewContextPromptV1, reviewContextPromptV2, 'review-context-v2'],
    [reviewRepoPromptV1, reviewRepoPromptV2, 'review-repo-v2'],
  ] as const;

  it('are the released v1 prompts plus only the hypotheticals rule, before Severity', () => {
    for (const [v1, v2, version] of pairs) {
      expect(v2.version).toBe(version);
      expect(v2.system.replace(HYPOTHETICALS_RULE, '')).toBe(v1.system);
      expect(v2.system.indexOf(HYPOTHETICALS_RULE)).toBe(
        v2.system.indexOf('## Severity') - HYPOTHETICALS_RULE.length,
      );
      // Identity check only: v2 must reuse v1's message builder unchanged.
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(v2.buildUserMessage).toBe(v1.buildUserMessage);
    }
  });

  it('forbid findings that need unshown values, the Phase 8.1 false positive', () => {
    expect(HYPOTHETICALS_RULE).toMatch(/a missing attribute/);
    expect(HYPOTHETICALS_RULE).toMatch(/unless shown code shows such values occur/);
    expect(HYPOTHETICALS_RULE).toMatch(
      /Confidence "high" means every link of the failing path is shown/,
    );
  });

  it('are the current prompts', () => {
    expect(
      [CURRENT_REVIEW_PROMPT, CURRENT_CONTEXT_REVIEW_PROMPT, CURRENT_REPO_REVIEW_PROMPT].map(
        (p) => p.version,
      ),
    ).toEqual(['review-v2', 'review-context-v2', 'review-repo-v2']);
  });
});
