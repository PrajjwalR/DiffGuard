import type {
  ContextSummary,
  DiffResult,
  RepositorySummary,
  ReviewFinding,
} from '@ai-code-reviewer/shared';

/** Always shown: what a Phase 2 review can and cannot tell you. */
export const BASE_LIMITATIONS: readonly string[] = [
  'Diff-focused review: only the two submitted versions of this file were analyzed. Other files, callers, dependencies, tests, and runtime configuration were not available.',
  'Findings are AI-generated assessments, not confirmed defects. Verify each one before acting on it.',
  'A review with no findings does not guarantee that the change is free of bugs.',
];

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Scope statements for a review that was given context files. */
function contextLimitations(context: ContextSummary): string[] {
  const { totals } = context;
  const notes: string[] = [];
  if (totals.suppliedFiles === 0) {
    notes.push(
      "No related file contents were supplied, so only the changed file's code was analyzed.",
    );
  } else if (totals.includedFiles === 0) {
    notes.push(
      `Diff-focused review: none of the ${plural(totals.suppliedFiles, 'supplied context file')} had a detectable link to the change, so only the changed file was analyzed.`,
    );
  } else {
    const excerpted =
      totals.excerptedFiles > 0 ? `, ${totals.excerptedFiles} of them as excerpts` : '';
    notes.push(
      `Context-aware review: the change was analyzed together with ${plural(totals.includedFiles, 'supplied file')}${excerpted}. Code that was not supplied (other callers, dependencies, configuration, runtime data) was not available, and the supplied files may not be the only callers.`,
    );
  }
  const excluded = context.files.filter((file) => file.inclusion === 'excluded');
  if (excluded.length > 0 && totals.includedFiles > 0) {
    notes.push(
      `${plural(excluded.length, 'supplied file')} ${excluded.length === 1 ? 'was' : 'were'} not sent to the AI: ${excluded.map((file) => `${file.path} (${file.reason.replace(/\.$/, '')})`).join('; ')}.`,
    );
  }
  if (context.unresolvedImports.length > 0) {
    notes.push(
      `The changed file imports code that was not supplied: ${context.unresolvedImports.join(', ')}. Its behavior is unknown to the review.`,
    );
  }
  if (!context.changedFile.analyzed) {
    notes.push(
      `Relationships could not be analyzed for ${context.changedFile.language ?? 'the changed file'} (supported: JavaScript, TypeScript, Python); context files were sent without relationship hints.`,
    );
  } else if (context.changedFile.path === null) {
    notes.push(
      'The changed file has no name, so imports of it could not be matched; relationships rely on names only.',
    );
  }
  const unanalyzed = context.files.filter(
    (file) => !file.analyzed && file.inclusion !== 'excluded' && file.role !== 'other',
  );
  if (unanalyzed.length > 0 && context.changedFile.analyzed) {
    notes.push(
      `Relationships were not analyzed for ${unanalyzed.map((file) => file.path).join(', ')} (language not supported); they were sent as plain context.`,
    );
  }
  if (context.files.some((file) => file.relationships.some((r) => r.kind === 'name_match'))) {
    notes.push(
      'Some relationships are name matches only (no import link was found) and may refer to unrelated code with the same name.',
    );
  }
  return notes;
}

/** Scope statement for a repository-mode review. */
function repositoryLimitation(repository: RepositorySummary): string {
  const omitted =
    repository.omittedEntries > 0
      ? ` ${plural(repository.omittedEntries, 'more related file')} did not fit in the map.`
      : '';
  return `Repository-aware review: the AI was given a map of ${plural(repository.entries, 'related file')} in the project folder (paths and import relationships from a syntax-only scan in the browser, not their contents) and was shown the code of ${repository.shownEntries} of them. Files that were not shown were not analyzed, and the map can miss relationships.${omitted}`;
}

export function buildLimitations(input: {
  diff: DiffResult;
  findings: readonly ReviewFinding[];
  discarded: number;
  droppedRelated?: number;
  context?: ContextSummary | null;
  repository?: RepositorySummary | null;
  /** Multi-file reviews (Stage 8.3): every changed file. */
  changes?: readonly { fileName: string; hasChanges: boolean }[];
  focus?: 'general' | 'security';
}): string[] {
  const changes = input.changes ?? [];
  const reviewedFiles = changes.filter((change) => change.hasChanges);
  const unchanged = changes.filter((change) => !change.hasChanges);
  const multiNotes =
    changes.length > 1
      ? [
          `Multi-file review: ${plural(reviewedFiles.length, 'changed file')} (${reviewedFiles.map((change) => change.fileName).join(', ')}) were reviewed together in one request.${unchanged.length > 0 ? ` ${unchanged.map((change) => change.fileName).join(', ')} had no line changes and ${unchanged.length === 1 ? 'was' : 'were'} not sent.` : ''} Related-file analysis (changed declarations) is summarized for the first file; other files' relationships are merged.`,
        ]
      : [];
  const limitations = input.context
    ? [
        ...multiNotes,
        ...(input.repository ? [repositoryLimitation(input.repository)] : []),
        ...contextLimitations(input.context),
        ...BASE_LIMITATIONS.slice(1),
      ]
    : [...BASE_LIMITATIONS];
  if (input.focus === 'security') {
    limitations.unshift(
      'Security-focused review: only security defects were looked for. Other bugs, such as logic errors that are not security issues, were not reported; run a general review for them.',
    );
  }
  if (!input.diff.language) {
    limitations.push(
      'The language could not be determined, so language-specific behavior may be missed.',
    );
  }
  if (!input.diff.minimal) {
    limitations.push(
      'The change was too large for a minimal diff; the model relied on the full file listings.',
    );
  }
  if (input.discarded > 0) {
    limitations.push(
      // Single-file reviews keep their Phase 2 wording: they cannot cite another file.
      input.context
        ? `${input.discarded} finding(s) returned by the AI were discarded because they were malformed, cited a file that was not supplied, or duplicated another finding.`
        : `${input.discarded} finding(s) returned by the AI were discarded because they were malformed or duplicated another finding.`,
    );
  }
  if ((input.droppedRelated ?? 0) > 0) {
    limitations.push(
      `${input.droppedRelated} related location(s) cited by the AI were dropped because they named a file that was not supplied or exceeded the limit of 3 per finding.`,
    );
  }
  const unverified = input.findings.filter(
    (finding) => !finding.evidenceVerified || finding.related.some((r) => !r.evidenceVerified),
  ).length;
  if (unverified > 0) {
    limitations.push(
      `${unverified} finding(s) quote evidence that could not be matched at the cited lines of the submitted code (or is too short to check). Treat them with extra caution.`,
    );
  }
  return limitations;
}
