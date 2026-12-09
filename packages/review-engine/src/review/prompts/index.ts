import { reviewContextPromptV1 } from './review-context-v1.js';
import { reviewRepoPromptV1 } from './review-repo-v1.js';
import { reviewPromptV1 } from './review-v1.js';
import { reviewContextPromptV2, reviewPromptV2, reviewRepoPromptV2 } from './review-v2.js';
import type { ReviewPrompt } from './types.js';

export type {
  ContextReviewPrompt,
  ContextReviewPromptInput,
  RepoReviewPrompt,
  RepoReviewPromptInput,
  ReviewPrompt,
  ReviewPromptInput,
} from './types.js';

/** The prompt used for new reviews. Older versions stay importable for comparison. */
export const CURRENT_REVIEW_PROMPT: ReviewPrompt = reviewPromptV2;

/** Used when the request includes context files; `CURRENT_REVIEW_PROMPT` otherwise. */
export const CURRENT_CONTEXT_REVIEW_PROMPT = reviewContextPromptV2;

/** Used in repository mode (a repository map was sent). */
export const CURRENT_REPO_REVIEW_PROMPT = reviewRepoPromptV2;

export {
  reviewContextPromptV1,
  reviewContextPromptV2,
  reviewPromptV1,
  reviewPromptV2,
  reviewRepoPromptV1,
  reviewRepoPromptV2,
};
