import type { CompareRequest, ReviewRequest } from '@ai-code-reviewer/shared';

export interface CompareFormValues {
  original: string;
  modified: string;
  fileName: string;
  language: string;
}

export const EMPTY_FORM_VALUES: CompareFormValues = {
  original: '',
  modified: '',
  fileName: '',
  language: '',
};

/**
 * Converts form fields to an API request, omitting blank optional metadata.
 * Always asks for word-level changes, which the diff viewer highlights.
 */
export function toCompareRequest(values: CompareFormValues): CompareRequest {
  const request: CompareRequest = {
    original: values.original,
    modified: values.modified,
    wordDiff: true,
  };
  const fileName = values.fileName.trim();
  const language = values.language.trim();
  if (fileName) request.fileName = fileName;
  if (language) request.language = language;
  return request;
}

export function isSameRequest(a: CompareRequest, b: CompareRequest): boolean {
  return (
    a.original === b.original &&
    a.modified === b.modified &&
    a.fileName === b.fileName &&
    a.language === b.language &&
    a.contextLines === b.contextLines &&
    a.wordDiff === b.wordDiff
  );
}

/** The review covers the same inputs as the comparison; diff display options don't apply. */
export function toReviewRequest(request: CompareRequest): ReviewRequest {
  const { contextLines: _contextLines, wordDiff: _wordDiff, ...reviewRequest } = request;
  return reviewRequest;
}
