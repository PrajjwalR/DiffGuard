import { CONTEXT_LIMITS } from '@ai-code-reviewer/shared';
import type { RepositoryMap } from '@ai-code-reviewer/shared';
import type {
  ChangedFileMatch,
  DependencyGraph,
  ScanResult,
  SuggestionResult,
} from '@ai-code-reviewer/repo-scan';
import { useCallback, useDeferredValue, useMemo, useState } from 'react';
import type { FolderSource } from '../repo/folder-access';
import { loadFolderAnalysis } from '../repo/load-folder-analysis';
import type { FolderAnalysisModule } from '../repo/load-folder-analysis';
import type { FolderReadResult } from '../repo/read-for-review';
import { useFolderScan } from './useFolderScan';

/** The changed file from Step 1. */
export interface ChangedFileInput {
  fileName: string;
  original: string;
  modified: string;
}

/** What the scanned folder says about the changed file. */
export interface FolderAnalysis {
  scanId: number;
  result: ScanResult;
  graph: DependencyGraph;
  match: ChangedFileMatch;
  /** The changed file in the folder, or null when it is not known yet. */
  changedPath: string | null;
  /** The user chose the changed file instead of matching Step 1's file name. */
  chosen: boolean;
  suggestions: SuggestionResult | null;
}

export type ProjectFolder = ReturnType<typeof useProjectFolder>;

/**
 * The selected project folder and its analysis for the changed file. Lives at
 * the page level so the review can send a repository map and add files the AI
 * asks for; the scan itself (and the folder access) belongs to `useFolderScan`.
 */
export function useProjectFolder(changedFile: ChangedFileInput) {
  const scan = useFolderScan();
  /** The analysis code, loaded when the first scan starts (in parallel with it). */
  const [lib, setLib] = useState<FolderAnalysisModule | null>(null);
  const [chosen, setChosen] = useState<{ scanId: number; path: string } | null>(null);
  const [includeMap, setIncludeMap] = useState(true);

  const done = scan.state.status === 'done' ? scan.state : null;
  const result = done?.result ?? null;
  const scanId = done?.id ?? null;
  const read = done?.read ?? null;
  /** Read-only Git data of the scanned folder; null without a scan. */
  const git = done?.git ?? null;
  const graph = useMemo(
    () => (lib && result ? lib.buildDependencyGraph(result) : null),
    [lib, result],
  );

  // Typing in Step 1 stays responsive: suggestions follow the code with a short lag.
  const fileName = useDeferredValue(changedFile.fileName);
  const original = useDeferredValue(changedFile.original);
  const modified = useDeferredValue(changedFile.modified);
  const match = useMemo<ChangedFileMatch>(
    () => (lib && graph ? lib.findChangedFile(graph, fileName) : { kind: 'none' }),
    [lib, graph, fileName],
  );
  const chosenPath = chosen && chosen.scanId === scanId ? chosen.path : null;
  const matchedPath = match.kind === 'exact' || match.kind === 'suffix' ? match.path : null;
  const changedPath = chosenPath ?? matchedPath;
  const suggestions = useMemo(
    () =>
      lib && graph && changedPath
        ? lib.suggestRelatedFiles(graph, { path: changedPath, original, modified })
        : null,
    [lib, graph, changedPath, original, modified],
  );

  const analysis: FolderAnalysis | null =
    result && graph && scanId !== null
      ? { scanId, result, graph, match, changedPath, chosen: chosenPath !== null, suggestions }
      : null;

  const chooseChanged = useCallback(
    (path: string | null) => {
      setChosen(path === null || scanId === null ? null : { scanId, path });
    },
    [scanId],
  );

  /** Re-reads and checks files for the review. Rejects when the folder was released. */
  const readFiles = useCallback(
    (paths: readonly string[]): Promise<FolderReadResult> =>
      read && lib
        ? lib.readForReview(read, paths)
        : Promise.reject(new DOMException('The folder was released', 'AbortError')),
    [read, lib],
  );

  const { start: startScan, fail } = scan;
  const start = useCallback(
    (source: FolderSource) => {
      startScan(source);
      loadFolderAnalysis().then(setLib, () => {
        fail('Project folder mode could not be loaded. Check your connection and try again.');
      });
    },
    [startScan, fail],
  );

  /** The repository map for `room` characters, or null (no analysis, turned off, nothing related). */
  const buildMap = useCallback(
    (room: number): RepositoryMap | null =>
      lib && includeMap && suggestions ? lib.buildRepositoryMap(suggestions, room) : null,
    [lib, includeMap, suggestions],
  );

  return {
    ...scan,
    start,
    buildMap,
    git,
    analysis,
    chooseChanged,
    readFiles,
    includeMap,
    setIncludeMap,
  };
}

/**
 * The repository map for the current review, sized to what the related files
 * leave of the context budget. Null without a folder analysis, when the user
 * turned the map off, or when nothing related was found.
 */
export function useRepositoryMap(
  folder: ProjectFolder,
  contextChars: number,
): RepositoryMap | null {
  const { buildMap } = folder;
  const room = CONTEXT_LIMITS.maxTotalChars - contextChars;
  return useMemo(() => buildMap(room), [buildMap, room]);
}
