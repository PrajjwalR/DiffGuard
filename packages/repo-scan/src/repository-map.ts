import {
  contextPathProblem,
  REPOSITORY_MAP_LIMITS,
  renderRepositoryEntry,
  repositoryMapChars,
  repositoryMapHeader,
} from '@ai-code-reviewer/shared';
import type {
  RepositoryAvailability,
  RepositoryEntry,
  RepositoryMap,
  RepositoryRelation,
  RepositoryRelationKind,
} from '@ai-code-reviewer/shared';
import type {
  Suggestion,
  SuggestionReasonKind,
  SuggestionResult,
  SuggestionStatus,
} from './suggest.js';

const RELATION: Readonly<Record<SuggestionReasonKind, RepositoryRelationKind>> = {
  'imported-by-change': 'imported_by_changed_file',
  'types-imported-by-change': 'imported_by_changed_file',
  'removed-import': 'import_removed_by_change',
  'imports-change': 'imports_changed_file',
  'test-imports-change': 'tests_changed_file',
  'test-name-match': 'test_name_match',
  'step-two-dependency': 'imported_by_related',
  'step-two-importer': 'imports_related',
  'step-two-test': 'tests_related',
};

const AVAILABILITY: Readonly<Record<SuggestionStatus, RepositoryAvailability>> = {
  selectable: 'available',
  blocked: 'blocked',
  'too-long': 'too_long',
};

const validPath = (path: string) => contextPathProblem(path) === null;

function toEntry(suggestion: Suggestion): RepositoryEntry | null {
  if (!validPath(suggestion.path)) return null;
  const relations: RepositoryRelation[] = [];
  for (const reason of suggestion.reasons) {
    const kind = RELATION[reason.kind];
    const via = reason.via ?? null;
    if (via !== null && !validPath(via)) continue;
    const existing = relations.find((relation) => relation.kind === kind && relation.via === via);
    if (existing) {
      // Certain wins: one certain reason makes the relation certain.
      existing.uncertain &&= reason.uncertain;
      continue;
    }
    if (relations.length < REPOSITORY_MAP_LIMITS.maxRelationsPerEntry) {
      relations.push({ kind, via, uncertain: reason.uncertain });
    }
  }
  if (relations.length === 0) return null;
  return {
    path: suggestion.path,
    role: suggestion.role,
    availability: AVAILABILITY[suggestion.status],
    relations,
  };
}

/**
 * The repository map for a review: the related files' paths and import
 * relationships, most relevant first, within the map limits and `maxChars`
 * (what is left of the context budget). Never the full tree, never contents.
 * Returns null when nothing related can be listed.
 */
export function buildRepositoryMap(
  result: SuggestionResult,
  maxChars: number = REPOSITORY_MAP_LIMITS.maxChars,
): RepositoryMap | null {
  const limit = Math.min(maxChars, REPOSITORY_MAP_LIMITS.maxChars);
  if (!validPath(result.changedPath)) return null;
  const entries: RepositoryEntry[] = [];
  let chars = repositoryMapHeader(result.changedPath).length;
  let skipped = 0;
  for (const suggestion of result.suggestions) {
    const entry = toEntry(suggestion);
    const size = entry ? renderRepositoryEntry(entry).length + 1 : 0;
    if (!entry || entries.length >= REPOSITORY_MAP_LIMITS.maxEntries || chars + size > limit) {
      skipped++;
      continue;
    }
    entries.push(entry);
    chars += size;
  }
  const map: RepositoryMap = { changedPath: result.changedPath, entries, omittedEntries: skipped };
  // The "N more not listed" line counts too: drop the least relevant entries until it fits.
  while (map.entries.length > 0 && repositoryMapChars(map) > limit) {
    map.entries.pop();
    map.omittedEntries++;
  }
  return map.entries.length > 0 ? map : null;
}
