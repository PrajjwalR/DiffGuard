import { z } from 'zod';

/** Input limits for a comparison. Shared so the UI can enforce them before sending. */
export const COMPARE_LIMITS = {
  maxCharsPerVersion: 200_000,
  maxLinesPerVersion: 10_000,
  maxFileNameLength: 255,
  maxLanguageLength: 50,
  defaultContextLines: 3,
  maxContextLines: 20,
} as const;

/** Number of lines as the diff engine counts them (a trailing newline does not start a new line). */
export function countLines(text: string): number {
  if (text === '') return 0;
  const breaks = text.match(/\r\n|\r|\n/g)?.length ?? 0;
  return /(\r\n|\r|\n)$/.test(text) ? breaks : breaks + 1;
}

const codeVersionSchema = z
  .string()
  .max(
    COMPARE_LIMITS.maxCharsPerVersion,
    `Must be at most ${COMPARE_LIMITS.maxCharsPerVersion.toLocaleString('en-US')} characters`,
  )
  .refine((text) => countLines(text) <= COMPARE_LIMITS.maxLinesPerVersion, {
    message: `Must be at most ${COMPARE_LIMITS.maxLinesPerVersion.toLocaleString('en-US')} lines`,
  });

/** Body of `POST /api/compare`. */
export const compareRequestSchema = z.strictObject({
  /** Version A: the code before the change. May be empty (file added). */
  original: codeVersionSchema,
  /** Version B: the code after the change. May be empty (file deleted). */
  modified: codeVersionSchema,
  fileName: z.string().trim().min(1).max(COMPARE_LIMITS.maxFileNameLength).optional(),
  /** Overrides language detection from `fileName`. */
  language: z.string().trim().min(1).max(COMPARE_LIMITS.maxLanguageLength).optional(),
  contextLines: z.number().int().min(0).max(COMPARE_LIMITS.maxContextLines).optional(),
  /**
   * Opt-in: mark which characters changed within modified lines (`changes` on
   * removed/added lines). Omitted or false keeps the response unchanged.
   */
  wordDiff: z.boolean().optional(),
});

export type CompareRequest = z.infer<typeof compareRequestSchema>;

const lineNumberSchema = z.number().int().positive();

/** A changed character range `[start, end)` within a line's `content`. */
export const lineChangeSchema = z.strictObject({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
});

export type LineChange = z.infer<typeof lineChangeSchema>;

/** Only present when requested with `wordDiff` and a meaningful in-line change was found. */
const lineChangesSchema = z.array(lineChangeSchema).optional();

/**
 * One line of a diff. Line numbers are 1-based and refer to the line in the
 * original (`oldLineNumber`) or modified (`newLineNumber`) version; the side a
 * line does not exist on is `null`.
 */
export const diffLineSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('context'),
    content: z.string(),
    oldLineNumber: lineNumberSchema,
    newLineNumber: lineNumberSchema,
  }),
  z.strictObject({
    type: z.literal('removed'),
    content: z.string(),
    oldLineNumber: lineNumberSchema,
    newLineNumber: z.null(),
    changes: lineChangesSchema,
  }),
  z.strictObject({
    type: z.literal('added'),
    content: z.string(),
    oldLineNumber: z.null(),
    newLineNumber: lineNumberSchema,
    changes: lineChangesSchema,
  }),
]);

export type DiffLine = z.infer<typeof diffLineSchema>;

/**
 * A contiguous region of changes plus surrounding context. `oldStart`/`newStart`
 * follow unified-diff convention: when a side has zero lines in the hunk, its
 * start is the line *after which* the change applies (0 = start of file).
 */
export const diffHunkSchema = z.strictObject({
  oldStart: z.number().int().nonnegative(),
  oldLines: z.number().int().nonnegative(),
  newStart: z.number().int().nonnegative(),
  newLines: z.number().int().nonnegative(),
  lines: z.array(diffLineSchema).min(1),
});

export type DiffHunk = z.infer<typeof diffHunkSchema>;

export const lineEndingSchema = z.enum(['lf', 'crlf', 'cr', 'mixed', 'none']);
export type LineEnding = z.infer<typeof lineEndingSchema>;

const versionInfoSchema = z.strictObject({
  lineCount: z.number().int().nonnegative(),
  /** Line endings are normalized before diffing; this records what the input used. */
  lineEnding: lineEndingSchema,
  endsWithNewline: z.boolean(),
});

/** Response body of `POST /api/compare`. */
export const diffResultSchema = z.strictObject({
  fileName: z.string().nullable(),
  /** Language as provided, or detected from `fileName`; `null` when unknown. */
  language: z.string().nullable(),
  /** `true` when at least one line differs (line-ending-only differences don't count). */
  hasChanges: z.boolean(),
  /**
   * `false` when the change was too large for a minimal line diff and the engine
   * fell back to showing the changed region as one block replacement.
   */
  minimal: z.boolean(),
  contextLines: z.number().int().nonnegative(),
  original: versionInfoSchema,
  modified: versionInfoSchema,
  stats: z.strictObject({
    additions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
    hunks: z.number().int().nonnegative(),
  }),
  hunks: z.array(diffHunkSchema),
});

export type DiffResult = z.infer<typeof diffResultSchema>;
