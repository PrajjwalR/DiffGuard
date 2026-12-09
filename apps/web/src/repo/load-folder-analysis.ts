import type * as FolderAnalysis from './folder-analysis';

export type FolderAnalysisModule = typeof FolderAnalysis;

let loading: Promise<FolderAnalysisModule> | null = null;

/**
 * Loads the folder analysis code once, on demand (it is a separate chunk). A
 * failed load can be retried.
 */
export function loadFolderAnalysis(): Promise<FolderAnalysisModule> {
  loading ??= import('./folder-analysis').catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}
