/**
 * Read-only Git history of the selected folder (Phase 6, ADR-047). A separate entry point,
 * so the Git library is only loaded where Git is used.
 */
export { createGitFs, pathReaderFromRoot, type PathReader } from './git-fs.js';
export {
  GIT_LIMITS,
  openGitRepository,
  workingFilesFromScan,
  type GitChange,
  type GitChanges,
  type GitChangeStatus,
  type GitCommit,
  type GitFileResult,
  type GitInfo,
  type GitOpenResult,
  type GitRepository,
  type GitVersion,
  type WorkingFiles,
} from './repository.js';
