import type { ChangedSymbol, DiffResult } from '@ai-code-reviewer/shared';
import type { Declaration } from './types.js';

/** The smallest declaration containing `line`, e.g. a method rather than its class. */
function innermost(declarations: readonly Declaration[], line: number): Declaration | null {
  let best: Declaration | null = null;
  for (const declaration of declarations) {
    if (line < declaration.startLine || line > declaration.endLine) continue;
    if (!best || declaration.endLine - declaration.startLine < best.endLine - best.startLine) {
      best = declaration;
    }
  }
  return best;
}

/**
 * Declarations touched by the change: the innermost declaration around each
 * added line (modified version) and each removed line (original version).
 *  - modified: exists in both versions.
 *  - added: only in the modified version.
 *  - removed: only in the original version (callers may now be broken).
 * Changes outside any declaration (top-level statements) yield no symbol.
 */
export function findChangedSymbols(
  diff: DiffResult,
  originalDeclarations: readonly Declaration[],
  modifiedDeclarations: readonly Declaration[],
): ChangedSymbol[] {
  const originalNames = new Set(originalDeclarations.map((d) => d.name));
  const modifiedNames = new Set(modifiedDeclarations.map((d) => d.name));
  const result = new Map<string, ChangedSymbol>();

  const add = (declaration: Declaration | null) => {
    if (!declaration || result.has(declaration.name)) return;
    const inOriginal = originalNames.has(declaration.name);
    const inModified = modifiedNames.has(declaration.name);
    result.set(declaration.name, {
      name: declaration.name,
      kind: declaration.kind,
      change: inOriginal && inModified ? 'modified' : inModified ? 'added' : 'removed',
    });
  };

  for (const hunk of diff.hunks) {
    for (const line of hunk.lines) {
      if (line.type === 'added') add(innermost(modifiedDeclarations, line.newLineNumber));
      if (line.type === 'removed') add(innermost(originalDeclarations, line.oldLineNumber));
    }
  }
  return [...result.values()];
}
