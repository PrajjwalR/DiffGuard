import { z } from 'zod';
import { contextFileRoleSchema, contextPathProblem, normalizeContextPath } from './context.js';

/**
 * Limits for the repository map sent with a repository-mode review (owner
 * decision D8 and point 2). The map's characters count inside the 150,000
 * character context budget.
 */
export const REPOSITORY_MAP_LIMITS = {
  maxEntries: 200,
  maxChars: 8_000,
  maxRelationsPerEntry: 4,
  /** Files the AI may ask to see, per review. */
  maxRequestedFiles: 5,
  maxRequestReasonChars: 300,
} as const;

/**
 * How a file in the project folder relates to the changed file, from the
 * browser's import scan (ADR-040):
 *  - imported_by_changed_file: the changed file (Version B) imports it.
 *  - import_removed_by_change: Version A imported it; the change removed the import.
 *  - imports_changed_file: it imports the changed file.
 *  - tests_changed_file: a test that imports the changed file.
 *  - test_name_match: a test whose file name matches the changed file; no import was found.
 *  - imported_by_related / imports_related / tests_related: one step further,
 *    through `via` (a file directly related to the changed file).
 */
export const REPOSITORY_RELATIONS = [
  'imported_by_changed_file',
  'import_removed_by_change',
  'imports_changed_file',
  'tests_changed_file',
  'test_name_match',
  'imported_by_related',
  'imports_related',
  'tests_related',
] as const;
export const repositoryRelationKindSchema = z.enum(REPOSITORY_RELATIONS);
export type RepositoryRelationKind = z.infer<typeof repositoryRelationKindSchema>;

const STEP_TWO_RELATIONS: ReadonlySet<RepositoryRelationKind> = new Set([
  'imported_by_related',
  'imports_related',
  'tests_related',
]);

/** Whether files can be sent: blocked (credentials) and too-long files never can. */
export const REPOSITORY_AVAILABILITY = ['available', 'blocked', 'too_long'] as const;
export const repositoryAvailabilitySchema = z.enum(REPOSITORY_AVAILABILITY);
export type RepositoryAvailability = z.infer<typeof repositoryAvailabilitySchema>;

/** A path in the map, held to the same rules as context file paths. */
const mapPathSchema = z
  .string()
  .transform(normalizeContextPath)
  .superRefine((path, ctx) => {
    const problem = contextPathProblem(path);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  });

export const repositoryRelationSchema = z
  .strictObject({
    kind: repositoryRelationKindSchema,
    /** The directly related file a one-step-further relation goes through; null otherwise. */
    via: mapPathSchema.nullable(),
    /** The relationship is a guess (path alias, module root, name match). */
    uncertain: z.boolean(),
  })
  .superRefine((relation, ctx) => {
    if (STEP_TWO_RELATIONS.has(relation.kind) !== (relation.via !== null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['via'],
        message: STEP_TWO_RELATIONS.has(relation.kind)
          ? 'This relation needs the file it goes through'
          : 'Only one-step-further relations go through another file',
      });
    }
  });

export type RepositoryRelation = z.infer<typeof repositoryRelationSchema>;

export const repositoryEntrySchema = z.strictObject({
  path: mapPathSchema,
  role: contextFileRoleSchema,
  availability: repositoryAvailabilitySchema,
  relations: z
    .array(repositoryRelationSchema)
    .min(1)
    .max(REPOSITORY_MAP_LIMITS.maxRelationsPerEntry),
});

export type RepositoryEntry = z.infer<typeof repositoryEntrySchema>;

/** The data a repository map holds, before its limits are checked. */
export interface RepositoryMapInput {
  changedPath: string;
  entries: readonly RepositoryEntry[];
  omittedEntries: number;
}

const RELATION_TEXT: Readonly<Record<RepositoryRelationKind, string>> = {
  imported_by_changed_file: 'imported by the changed file',
  import_removed_by_change: 'imported by Version A only (the change removed the import)',
  imports_changed_file: 'imports the changed file',
  tests_changed_file: 'test that imports the changed file',
  test_name_match: 'test whose name matches the changed file (no import found)',
  imported_by_related: 'imported by',
  imports_related: 'imports',
  tests_related: 'test of',
};

const AVAILABILITY_TEXT: Readonly<Record<RepositoryAvailability, string>> = {
  available: '',
  blocked: ' [cannot be sent: contains credentials]',
  too_long: ' [cannot be sent: too long]',
};

/** One map line, e.g. `src/cart.ts (source): imports the changed file; test of src/a.ts (uncertain)`. */
export function renderRepositoryEntry(entry: RepositoryEntry): string {
  const relations = entry.relations
    .map(
      (relation) =>
        `${RELATION_TEXT[relation.kind]}${relation.via === null ? '' : ` ${relation.via}`}${relation.uncertain ? ' (uncertain)' : ''}`,
    )
    .join('; ');
  return `${entry.path} (${entry.role}): ${relations}${AVAILABILITY_TEXT[entry.availability]}`;
}

export const repositoryMapHeader = (changedPath: string) =>
  `Changed file in the project folder: ${changedPath}`;

export const repositoryMapFooter = (omitted: number) =>
  `… ${omitted} more related ${omitted === 1 ? 'file is' : 'files are'} not listed.`;

/**
 * The map as plain text: a header, one line per entry, and a note about
 * entries left out. Its length is what counts against the limits; the prompt
 * renders the same lines with a shown / not shown marker each.
 */
export function renderRepositoryMap(map: RepositoryMapInput): string {
  return [
    repositoryMapHeader(map.changedPath),
    ...map.entries.map(renderRepositoryEntry),
    ...(map.omittedEntries > 0 ? [repositoryMapFooter(map.omittedEntries)] : []),
  ].join('\n');
}

export const repositoryMapChars = (map: RepositoryMapInput) => renderRepositoryMap(map).length;

/**
 * Paths and import relationships of the files related to the changed file in
 * the user's project folder, built in the browser (never the full tree).
 * The AI sees which related files exist but were not supplied, and can ask
 * for them by path.
 */
export const repositoryMapSchema = z
  .strictObject({
    changedPath: mapPathSchema,
    entries: z
      .array(repositoryEntrySchema)
      .max(
        REPOSITORY_MAP_LIMITS.maxEntries,
        `A repository map may list at most ${REPOSITORY_MAP_LIMITS.maxEntries} files`,
      ),
    /** Related files the browser found but left out to stay within the limits. */
    omittedEntries: z.number().int().nonnegative(),
  })
  .superRefine((map, ctx) => {
    const chars = repositoryMapChars(map);
    if (chars > REPOSITORY_MAP_LIMITS.maxChars) {
      ctx.addIssue({
        code: 'custom',
        message: `The repository map may be at most ${REPOSITORY_MAP_LIMITS.maxChars.toLocaleString('en-US')} characters (it is ${chars.toLocaleString('en-US')})`,
      });
    }
    const changed = map.changedPath.toLowerCase();
    const seen = new Set<string>();
    map.entries.forEach((entry, index) => {
      const key = entry.path.toLowerCase();
      if (key === changed) {
        ctx.addIssue({
          code: 'custom',
          path: ['entries', index, 'path'],
          message: 'The changed file cannot be an entry of its own map',
        });
      } else if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['entries', index, 'path'],
          message: `Duplicate path "${entry.path}"`,
        });
      }
      seen.add(key);
    });
  });

export type RepositoryMap = z.infer<typeof repositoryMapSchema>;

/** A file from the repository map that the AI asked to see, validated by the server. */
export const requestedFileSchema = z.strictObject({
  path: z.string(),
  reason: z.string().min(1),
});

export type RequestedFile = z.infer<typeof requestedFileSchema>;

/** What a repository-mode review sent from the map. */
export const repositorySummarySchema = z.strictObject({
  changedPath: z.string(),
  entries: z.number().int().nonnegative(),
  /** Map entries whose content was shown to the AI as context files. */
  shownEntries: z.number().int().nonnegative(),
  omittedEntries: z.number().int().nonnegative(),
  chars: z.number().int().nonnegative(),
});

export type RepositorySummary = z.infer<typeof repositorySummarySchema>;
