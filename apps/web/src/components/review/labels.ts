import type {
  Confidence,
  FindingCategory,
  FindingLocation,
  FindingOrigin,
  Severity,
} from '@ai-code-reviewer/shared';

export const SEVERITY_LABEL: Readonly<Record<Severity, string>> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  info: 'Info',
};

export const CATEGORY_LABEL: Readonly<Record<FindingCategory, string>> = {
  logic: 'Logic error',
  regression: 'Regression risk',
  edge_case: 'Edge case',
  error_handling: 'Error handling',
  security: 'Security',
  concurrency: 'Async / concurrency',
  data_integrity: 'Data integrity',
  other: 'Other',
};

/** Shown as evidence strength, deliberately not as a percentage or probability. */
export const CONFIDENCE_LABEL: Readonly<Record<Confidence, string>> = {
  high: 'Strong evidence',
  medium: 'Likely',
  low: 'Needs verification',
};

export const CONFIDENCE_HINT: Readonly<Record<Confidence, string>> = {
  high: 'The AI traced the failing path through the submitted code.',
  medium: 'Strong evidence, but part of the reasoning depends on code that was not submitted.',
  low: 'A plausible concern the AI could not confirm. Verify before acting.',
};

/** Where a finding comes from, as decided by the server's validation. */
export const ORIGIN_LABEL: Readonly<Record<FindingOrigin, string>> = {
  changed_file: 'Changed file',
  cross_file: 'Cross-file',
};

export function formatLocation(fileName: string | null, location: FindingLocation): string {
  const file = fileName ?? 'Submitted file';
  if (location.precision === 'unavailable') {
    return `${file} · exact lines unavailable`;
  }
  const lines =
    location.startLine === location.endLine
      ? `line ${location.startLine}`
      : `lines ${location.startLine}–${location.endLine}`;
  // Context files have a single version; only the changed file has original/modified.
  if (location.side === 'context') return `${file} · ${lines}`;
  const version = location.side === 'modified' ? 'modified' : 'original';
  return `${file} · ${version} ${lines}`;
}
