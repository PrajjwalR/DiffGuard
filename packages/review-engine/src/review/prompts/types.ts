import type { DiffResult } from '@ai-code-reviewer/shared';
import type { PreparedContext } from '../../context/prepare-context.js';
import type { PreparedRepository } from '../repository.js';

export interface ReviewPromptInput {
  fileName: string | null;
  language: string | null;
  original: string;
  modified: string;
  diff: DiffResult;
}

/**
 * A versioned review prompt. Changing review behaviour means adding a new
 * version (e.g. `review-v2`) and switching `CURRENT_REVIEW_PROMPT`, so results
 * can always be traced back to the exact prompt that produced them.
 */
export interface ReviewPrompt {
  readonly version: string;
  readonly system: string;
  buildUserMessage(input: ReviewPromptInput): string;
}

export interface ContextReviewPromptInput extends ReviewPromptInput {
  context: PreparedContext;
}

/** A versioned prompt for reviews that include supplied context files. */
export interface ContextReviewPrompt {
  readonly version: string;
  readonly system: string;
  buildUserMessage(input: ContextReviewPromptInput): string;
}

export interface RepoReviewPromptInput extends ContextReviewPromptInput {
  repository: PreparedRepository;
}

/** A versioned prompt for repository-mode reviews (repository map plus supplied files). */
export interface RepoReviewPrompt {
  readonly version: string;
  readonly system: string;
  buildUserMessage(input: RepoReviewPromptInput): string;
}
