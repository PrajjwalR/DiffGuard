import type { ContextFileRole, ContextInclusion } from '@ai-code-reviewer/shared';

export const INCLUSION_LABEL: Readonly<Record<ContextInclusion, string>> = {
  full: 'Sent in full',
  excerpt: 'Sent as excerpts',
  excluded: 'Not sent',
};

export const ROLE_LABEL: Readonly<Record<ContextFileRole, string>> = {
  source: 'Source',
  test: 'Test',
  types: 'Types',
  other: 'Other',
};
