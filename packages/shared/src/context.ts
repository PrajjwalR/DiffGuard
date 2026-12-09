import { z } from 'zod';
import { LANGUAGE_BY_EXTENSION } from './language.js';
import { describeSecretFinding, detectSecrets } from './secrets.js';

/**
 * Limits for related files supplied as review context. Shared so the UI can
 * enforce them before anything is sent. Context is sent to a paid AI provider
 * together with the changed file, so these are deliberately modest.
 */
export const CONTEXT_LIMITS = {
  maxFiles: 20,
  maxCharsPerFile: 50_000,
  maxTotalChars: 150_000,
  maxPathLength: 255,
} as const;

/**
 * Rough token count for `chars` characters of code (about 4 characters per
 * token). Always shown as an estimate: real counts depend on the provider's tokenizer.
 */
export const estimateTokens = (chars: number) => Math.ceil(chars / 4);

/** Text formats accepted besides the languages `detectLanguage` knows. */
const EXTRA_TEXT_EXTENSIONS = ['h', 'hh', 'txt'] as const;

/** Lower-case extensions (without the dot) accepted as context files. */
export const SUPPORTED_CONTEXT_EXTENSIONS: readonly string[] = [
  ...Object.keys(LANGUAGE_BY_EXTENSION),
  ...EXTRA_TEXT_EXTENSIONS,
].sort();

/** Extension-less file names accepted as context files. */
const SUPPORTED_CONTEXT_FILE_NAMES = new Set(['dockerfile', 'makefile']);

/**
 * Characters allowed in a context path. Deliberately narrow: paths are shown to
 * the model inside markup and to users in the UI, so quotes, angle brackets,
 * backticks, and control characters are never accepted.
 */
const SAFE_PATH = /^[A-Za-z0-9._@+\-/ ()[\]]+$/;

/**
 * Canonical form of a user-supplied path: trimmed, forward slashes, no leading
 * `./`, no repeated slashes. Validation runs on the canonical form.
 */
export function normalizeContextPath(path: string): string {
  return path
    .trim()
    .replaceAll('\\', '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^(\.\/)+/, '');
}

/**
 * Returns why `path` (already normalized) is not acceptable as a context file
 * path, or `null` when it is. Paths are labels for user-supplied text; nothing
 * is ever read from or written to the file system with them, but they are
 * still held to relative, traversal-free paths.
 */
export function contextPathProblem(path: string): string | null {
  if (path === '') return 'Path is required';
  if (path.length > CONTEXT_LIMITS.maxPathLength) {
    return `Path must be at most ${CONTEXT_LIMITS.maxPathLength} characters`;
  }
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return 'Path must be relative';
  if (!SAFE_PATH.test(path)) {
    return 'Path may only contain letters, digits, spaces, and . _ - / @ + ( ) [ ]';
  }
  const segments = path.split('/');
  if (segments.some((segment) => segment === '..' || segment === '.')) {
    return 'Path must not contain "." or ".." segments';
  }
  if (segments.some((segment) => segment.trim() === '')) return 'Path has an empty segment';

  const baseName = (segments[segments.length - 1] ?? '').toLowerCase();
  if (SUPPORTED_CONTEXT_FILE_NAMES.has(baseName)) return null;
  const dot = baseName.lastIndexOf('.');
  const extension = dot > 0 ? baseName.slice(dot + 1) : '';
  if (!SUPPORTED_CONTEXT_EXTENSIONS.includes(extension)) {
    return extension
      ? `Unsupported file type ".${extension}"`
      : 'File type could not be determined from the path';
  }
  return null;
}

/**
 * Text that contains NUL characters is treated as binary. Browsers decode
 * files before sending them; the server rejects anything that still looks binary.
 */
export function looksBinary(content: string): boolean {
  return content.includes('\u0000');
}

/**
 * A related file the user explicitly chose to include in a review.
 * Secret detection runs here, so the API enforces it for every context file,
 * however it was added: files with high-confidence credentials are rejected;
 * possible secrets are rejected unless the user confirmed them
 * (`acknowledgeSecretWarning`). Contents are never modified.
 */
export const contextFileSchema = z
  .strictObject({
    path: z
      .string()
      .transform(normalizeContextPath)
      .superRefine((path, ctx) => {
        const problem = contextPathProblem(path);
        if (problem) ctx.addIssue({ code: 'custom', message: problem });
      }),
    content: z
      .string()
      .max(
        CONTEXT_LIMITS.maxCharsPerFile,
        `Must be at most ${CONTEXT_LIMITS.maxCharsPerFile.toLocaleString('en-US')} characters`,
      )
      .refine((content) => !looksBinary(content), 'Binary content is not supported'),
    /** The user confirmed that "possible secret" findings in this file are not real secrets. */
    acknowledgeSecretWarning: z.boolean().optional(),
  })
  .superRefine((file, ctx) => {
    for (const finding of detectSecrets(file.content)) {
      if (finding.confidence === 'possible' && file.acknowledgeSecretWarning === true) continue;
      ctx.addIssue({ code: 'custom', path: ['content'], message: describeSecretFinding(finding) });
    }
  });

export type ContextFile = z.infer<typeof contextFileSchema>;

/** The optional `context` list of a review request, with list-level limits. */
export const contextFilesSchema = z
  .array(contextFileSchema)
  .max(CONTEXT_LIMITS.maxFiles, `At most ${CONTEXT_LIMITS.maxFiles} context files are allowed`)
  .superRefine((files, ctx) => {
    const total = files.reduce((sum, file) => sum + file.content.length, 0);
    if (total > CONTEXT_LIMITS.maxTotalChars) {
      ctx.addIssue({
        code: 'custom',
        message: `Context files may total at most ${CONTEXT_LIMITS.maxTotalChars.toLocaleString('en-US')} characters`,
      });
    }
    const seen = new Map<string, number>();
    files.forEach((file, index) => {
      // Case-insensitive: on many file systems these would be the same file.
      const key = file.path.toLowerCase();
      const first = seen.get(key);
      if (first === undefined) seen.set(key, index);
      else {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'path'],
          message: `Duplicate path "${file.path}" (also context file ${first + 1})`,
        });
      }
    });
  });

/** How much of a context file was sent to the model. */
export const CONTEXT_INCLUSIONS = ['full', 'excerpt', 'excluded'] as const;
export const contextInclusionSchema = z.enum(CONTEXT_INCLUSIONS);
export type ContextInclusion = z.infer<typeof contextInclusionSchema>;

export const CONTEXT_FILE_ROLES = ['source', 'test', 'types', 'other'] as const;
export const contextFileRoleSchema = z.enum(CONTEXT_FILE_ROLES);
export type ContextFileRole = z.infer<typeof contextFileRoleSchema>;

/**
 * A relationship the context builder found by static analysis of the supplied
 * files. `lines` are 1-based lines in the context file (empty when not applicable).
 *  - imports_changed_file: the context file imports the changed file.
 *  - imported_by_changed_file: the changed file imports the context file.
 *  - references_changed_symbol: the context file imports the changed file and uses a changed symbol.
 *  - name_match: the context file uses a changed symbol's name but no import link was found.
 *  - tests_changed_file: a test file linked to the changed file by import, reference, or name.
 *  - related_via_import: imported by another related context file (one step removed).
 */
export const RELATIONSHIP_KINDS = [
  'imports_changed_file',
  'imported_by_changed_file',
  'references_changed_symbol',
  'name_match',
  'tests_changed_file',
  'related_via_import',
] as const;
export const relationshipKindSchema = z.enum(RELATIONSHIP_KINDS);
export type RelationshipKind = z.infer<typeof relationshipKindSchema>;

export const contextRelationshipSchema = z.strictObject({
  kind: relationshipKindSchema,
  /** The changed symbol or imported name involved, when there is one. */
  symbol: z.string().nullable(),
  lines: z.array(z.number().int().positive()),
});

export type ContextRelationship = z.infer<typeof contextRelationshipSchema>;

export const preparedContextFileSchema = z.strictObject({
  path: z.string(),
  language: z.string().nullable(),
  role: contextFileRoleSchema,
  chars: z.number().int().nonnegative(),
  lines: z.number().int().nonnegative(),
  /** Whether imports and declarations could be extracted for this language. */
  analyzed: z.boolean(),
  inclusion: contextInclusionSchema,
  /** Why the file was included, excerpted, or excluded, in plain words. */
  reason: z.string(),
  relationships: z.array(contextRelationshipSchema),
});

export type PreparedContextFile = z.infer<typeof preparedContextFileSchema>;

export const changedSymbolSchema = z.strictObject({
  name: z.string(),
  kind: z.string(),
  /** `removed` exists only in the original version; `added` only in the modified one. */
  change: z.enum(['modified', 'added', 'removed']),
});

export type ChangedSymbol = z.infer<typeof changedSymbolSchema>;

/**
 * What the context builder found and decided, before any AI call. Returned by
 * `POST /api/context/prepare` and embedded in contextual review results.
 */
export const contextSummarySchema = z.strictObject({
  changedFile: z.strictObject({
    path: z.string().nullable(),
    language: z.string().nullable(),
    analyzed: z.boolean(),
    changedSymbols: z.array(changedSymbolSchema),
  }),
  files: z.array(preparedContextFileSchema),
  /** Relative imports of the changed file that no supplied file satisfies. */
  unresolvedImports: z.array(z.string()),
  totals: z.strictObject({
    suppliedFiles: z.number().int().nonnegative(),
    includedFiles: z.number().int().nonnegative(),
    excerptedFiles: z.number().int().nonnegative(),
    excludedFiles: z.number().int().nonnegative(),
    suppliedChars: z.number().int().nonnegative(),
    /** Characters of context actually placed in the prompt. */
    includedChars: z.number().int().nonnegative(),
  }),
});

export type ContextSummary = z.infer<typeof contextSummarySchema>;
