import { reviewContextPromptV1 } from './review-context-v1.js';
import { reviewRepoPromptV1 } from './review-repo-v1.js';
import { reviewPromptV1 } from './review-v1.js';
import type { ContextReviewPrompt, RepoReviewPrompt, ReviewPrompt } from './types.js';

/**
 * Phase 8.2 (ADR-049): the v1 prompts plus one rule, measured against the
 * evaluation set. In Phase 8.1 every false positive was a hypothetical about
 * values the shown code never produces ("if an object without an id is
 * passed"). The v1 texts are released and stay unchanged (ADR-020).
 */
export const HYPOTHETICALS_RULE = `## Hypotheticals about unshown values are not findings
A finding needs a failure the shown code makes reachable. Do not report what would happen if a caller passed a value of a different shape or type than the code expects (a missing attribute, a null where an object is used, a string where a number is used) unless shown code shows such values occur: a shown caller passes one, Version A explicitly handled that case and the change removed the handling, or a shown type allows it. Using an attribute, parameter, or return value the way the surrounding code already uses it is not a defect. When only unshown code could make the failure reachable, report nothing; in reviews that have a missingContext field, you may note the open question there instead. Confidence "high" means every link of the failing path is shown.

`;

function withRule(system: string): string {
  const marker = '## Severity';
  const index = system.indexOf(marker);
  if (index < 0) throw new Error('Prompt layout changed: "## Severity" not found');
  return `${system.slice(0, index)}${HYPOTHETICALS_RULE}${system.slice(index)}`;
}

export const reviewPromptV2: ReviewPrompt = {
  ...reviewPromptV1,
  version: 'review-v2',
  system: withRule(reviewPromptV1.system),
};

export const reviewContextPromptV2: ContextReviewPrompt = {
  ...reviewContextPromptV1,
  version: 'review-context-v2',
  system: withRule(reviewContextPromptV1.system),
};

export const reviewRepoPromptV2: RepoReviewPrompt = {
  ...reviewRepoPromptV1,
  version: 'review-repo-v2',
  system: withRule(reviewRepoPromptV1.system),
};
