/**
 * The folder analysis code (dependency graph, suggestions, repository map,
 * re-reading files for the review). Loaded on demand when a folder scan
 * starts, so visitors who never select a folder don't download it.
 */
export {
  buildDependencyGraph,
  buildRepositoryMap,
  findChangedFile,
  suggestRelatedFiles,
} from '@ai-code-reviewer/repo-scan';
export { readForReview } from './read-for-review';
