/** An import (or re-export / require) found in a file. */
export interface ImportRef {
  /** The module specifier exactly as written, e.g. `./price` or `app.models`. */
  specifier: string;
  /**
   * Imported names as declared by the target module (`*` for namespace, star,
   * or whole-module imports) and the local name each is bound to in this file.
   */
  bindings: { imported: string; local: string }[];
  /** 1-based line of the import statement. */
  line: number;
}

/** A named declaration: function, class, method, interface, type, enum, or variable. */
export interface Declaration {
  name: string;
  kind: string;
  /** 1-based, inclusive. */
  startLine: number;
  endLine: number;
  exported: boolean;
}

/**
 * What lightweight static analysis could learn about one file. This is not a
 * compiler: it reads syntax only, never resolves types, and never executes code.
 */
export interface FileAnalysis {
  /** `false` when the language has no analyzer; the other fields are then empty. */
  analyzed: boolean;
  imports: ImportRef[];
  declarations: Declaration[];
  /** Identifier name → 1-based lines where it is used (declaration names excluded). */
  references: ReadonlyMap<string, readonly number[]>;
}

export const NOT_ANALYZED: FileAnalysis = {
  analyzed: false,
  imports: [],
  declarations: [],
  references: new Map(),
};
