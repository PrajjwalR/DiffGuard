import type { ContextSummary, ReviewRequest } from '@ai-code-reviewer/shared';
import { prepareContext } from '../context/prepare-context.js';
import { prepareMultiContext } from '../context/prepare-multi-context.js';
import { computeDiff } from '../diff/compute-diff.js';

/**
 * What a review would send, without calling any AI: the context builder's
 * relationships and inclusion decisions for a review request (for several
 * changed files, the same merged preparation a review uses). Input is assumed
 * to be validated against `reviewRequestSchema`.
 */
export function prepareContextSummary(input: ReviewRequest): ContextSummary {
  const diff = computeDiff(input);
  const additional = input.additionalChanges ?? [];
  if (additional.length > 0) {
    const changes = [
      { fileName: diff.fileName ?? '', original: input.original, modified: input.modified, diff },
      ...additional.map((change) => ({
        ...change,
        diff: computeDiff({
          original: change.original,
          modified: change.modified,
          fileName: change.fileName,
        }),
      })),
    ];
    const reviewed = changes.filter((change) => change.diff.hasChanges);
    return prepareMultiContext(reviewed.length > 0 ? reviewed : changes, input.context ?? [])
      .summary;
  }
  return prepareContext({
    fileName: diff.fileName,
    original: input.original,
    modified: input.modified,
    diff,
    context: input.context ?? [],
  }).summary;
}
