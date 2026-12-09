import type {
  ContextFile,
  ContextInclusion,
  ContextRelationship,
  ContextSummary,
  DiffResult,
  PreparedContextFile,
} from '@ai-code-reviewer/shared';
import { prepareContext } from './prepare-context.js';
import type { PreparedContext, PromptContextFile } from './prepare-context.js';

/** One changed file of a multi-file review (Stage 8.3). */
export interface ChangeInput {
  fileName: string;
  original: string;
  modified: string;
  diff: DiffResult;
}

const RANK: Readonly<Record<ContextInclusion, number>> = { excluded: 0, excerpt: 1, full: 2 };

/** Sorted, merged 1-based inclusive ranges. */
function mergeRanges(ranges: readonly (readonly [number, number])[]): [number, number][] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [start, end] of sorted) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

const stemOf = (path: string) =>
  (path.split('/').pop() ?? path).replace(/\.[^.]+$/, '').toLowerCase();

/**
 * Prepares related files for several changed files: the context builder runs
 * once per change and the results are merged, so a related file is shown when
 * it relates to any change (in full if any change needs it in full, otherwise
 * the union of the excerpts). The summary's changed file is the first change.
 * Imports of another changed file are not "unresolved": that file is shown.
 */
export function prepareMultiContext(
  changes: readonly ChangeInput[],
  context: readonly ContextFile[],
): PreparedContext {
  const prepared = changes.map((change) =>
    prepareContext({
      fileName: change.fileName,
      original: change.original,
      modified: change.modified,
      diff: change.diff,
      context,
    }),
  );
  const [primary] = prepared;
  if (!primary) throw new Error('prepareMultiContext needs at least one change');
  if (prepared.length === 1) return primary;

  const files = new Map<string, PreparedContextFile>();
  const relationshipKeys = new Map<string, Set<string>>();
  prepared.forEach((result, index) => {
    const via = index === 0 ? '' : ` (for ${changes[index]?.fileName ?? 'another changed file'})`;
    for (const file of result.summary.files) {
      const current = files.get(file.path);
      const keys = relationshipKeys.get(file.path) ?? new Set<string>();
      relationshipKeys.set(file.path, keys);
      const fresh = file.relationships.filter((relationship: ContextRelationship) => {
        const key = JSON.stringify(relationship);
        if (keys.has(key)) return false;
        keys.add(key);
        return true;
      });
      if (!current) {
        files.set(file.path, { ...file, reason: `${file.reason}${via}`, relationships: fresh });
      } else {
        const better = RANK[file.inclusion] > RANK[current.inclusion];
        files.set(file.path, {
          ...current,
          ...(better ? { inclusion: file.inclusion, reason: `${file.reason}${via}` } : {}),
          relationships: [...current.relationships, ...fresh],
        });
      }
    }
  });

  const shown = new Map<string, PromptContextFile[]>();
  for (const result of prepared) {
    for (const file of result.promptFiles) {
      shown.set(file.path, [...(shown.get(file.path) ?? []), file]);
    }
  }
  const promptFiles: PromptContextFile[] = [...shown.values()].flatMap((versions) => {
    const [first] = versions;
    if (!first) return [];
    const summary = files.get(first.path);
    const full = versions.some((file) => file.inclusion === 'full');
    return [
      {
        ...first,
        inclusion: full ? 'full' : 'excerpt',
        reason: summary?.reason ?? first.reason,
        ranges: full
          ? [[1, first.lines.length] as [number, number]]
          : mergeRanges(versions.flatMap((file) => file.ranges)),
      },
    ];
  });

  const changedStems = new Set(changes.map((change) => stemOf(change.fileName)));
  const unresolvedImports = [
    ...new Set(prepared.flatMap((result) => result.summary.unresolvedImports)),
  ].filter((specifier) => !changedStems.has(stemOf(specifier)));

  const allFiles = [...files.values()];
  const includedChars = promptFiles.reduce(
    (sum, file) =>
      sum +
      file.ranges.reduce(
        (rangeSum, [start, end]) =>
          rangeSum + file.lines.slice(start - 1, end).reduce((s, line) => s + line.length + 1, 0),
        0,
      ),
    0,
  );
  const summary: ContextSummary = {
    changedFile: primary.summary.changedFile,
    files: allFiles,
    unresolvedImports,
    totals: {
      suppliedFiles: allFiles.length,
      includedFiles: promptFiles.length,
      excerptedFiles: promptFiles.filter((file) => file.inclusion === 'excerpt').length,
      excludedFiles: allFiles.length - promptFiles.length,
      suppliedChars: primary.summary.totals.suppliedChars,
      includedChars,
    },
  };
  return { summary, promptFiles };
}
