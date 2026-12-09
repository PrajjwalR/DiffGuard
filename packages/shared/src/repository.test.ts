import { describe, expect, it } from 'vitest';
import {
  REPOSITORY_MAP_LIMITS,
  renderRepositoryMap,
  repositoryMapChars,
  repositoryMapSchema,
} from './repository.js';
import type { RepositoryEntry } from './repository.js';
import { reviewRequestSchema } from './review.js';

const entry = (path: string, overrides: Partial<RepositoryEntry> = {}): RepositoryEntry => ({
  path,
  role: 'source',
  availability: 'available',
  relations: [{ kind: 'imports_changed_file', via: null, uncertain: false }],
  ...overrides,
});

const MAP = {
  changedPath: 'src/price.ts',
  entries: [
    entry('src/cart.ts'),
    entry('src/cart.test.ts', {
      role: 'test',
      relations: [{ kind: 'tests_related', via: 'src/cart.ts', uncertain: false }],
    }),
    entry('src/config.ts', {
      availability: 'blocked',
      relations: [{ kind: 'imported_by_changed_file', via: null, uncertain: true }],
    }),
  ],
  omittedEntries: 2,
};

describe('renderRepositoryMap', () => {
  it('renders one plain line per entry, with availability, guesses, and omissions', () => {
    expect(renderRepositoryMap(MAP)).toBe(
      [
        'Changed file in the project folder: src/price.ts',
        'src/cart.ts (source): imports the changed file',
        'src/cart.test.ts (test): test of src/cart.ts',
        'src/config.ts (source): imported by the changed file (uncertain) [cannot be sent: contains credentials]',
        '… 2 more related files are not listed.',
      ].join('\n'),
    );
  });
});

describe('repositoryMapSchema', () => {
  it('accepts a valid map and normalizes paths', () => {
    const parsed = repositoryMapSchema.parse({
      ...MAP,
      changedPath: './src/price.ts',
      entries: [entry('src\\cart.ts')],
    });
    expect(parsed.changedPath).toBe('src/price.ts');
    expect(parsed.entries[0]?.path).toBe('src/cart.ts');
  });

  it('holds paths to the context path rules', () => {
    for (const path of ['../secret.ts', '/etc/passwd.ts', 'src/a<b>.ts', 'image.png']) {
      expect(repositoryMapSchema.safeParse({ ...MAP, entries: [entry(path)] }).success).toBe(false);
    }
  });

  it('rejects the changed file and duplicates as entries', () => {
    expect(
      repositoryMapSchema.safeParse({ ...MAP, entries: [entry('SRC/price.ts')] }).success,
    ).toBe(false);
    expect(
      repositoryMapSchema.safeParse({ ...MAP, entries: [entry('src/a.ts'), entry('src/A.ts')] })
        .success,
    ).toBe(false);
  });

  it('requires `via` exactly for one-step-further relations', () => {
    const withVia = entry('src/a.ts', {
      relations: [{ kind: 'imports_changed_file', via: 'src/b.ts', uncertain: false }],
    });
    const withoutVia = entry('src/a.ts', {
      relations: [{ kind: 'imports_related', via: null, uncertain: false }],
    });
    expect(repositoryMapSchema.safeParse({ ...MAP, entries: [withVia] }).success).toBe(false);
    expect(repositoryMapSchema.safeParse({ ...MAP, entries: [withoutVia] }).success).toBe(false);
  });

  it('enforces 200 entries and 8,000 characters', () => {
    const many = Array.from({ length: REPOSITORY_MAP_LIMITS.maxEntries + 1 }, (_, i) =>
      entry(`s/${i}.ts`),
    );
    const messages = (entries: RepositoryEntry[]) =>
      repositoryMapSchema
        .safeParse({ ...MAP, entries })
        .error?.issues.map((issue) => issue.message) ?? [];
    expect(messages(many)).toContain('A repository map may list at most 200 files');
    // 200 entries pass the count rule (in practice the character limit is reached first).
    expect(messages(many.slice(0, 200))).not.toContain(
      'A repository map may list at most 200 files',
    );
    expect(repositoryMapSchema.safeParse({ ...MAP, entries: many.slice(0, 100) }).success).toBe(
      true,
    );

    const long = Array.from({ length: 80 }, (_, i) =>
      entry(`src/${'deeply/nested/'.repeat(4)}module-${i}.ts`),
    );
    const map = { ...MAP, entries: long };
    expect(repositoryMapChars(map)).toBeGreaterThan(REPOSITORY_MAP_LIMITS.maxChars);
    const result = repositoryMapSchema.safeParse(map);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/at most 8,000 characters/);
  });
});

describe('reviewRequestSchema in repository mode', () => {
  const base = { original: 'a\n', modified: 'b\n', fileName: 'price.ts' };

  it('requires the map exactly in repository mode', () => {
    expect(reviewRequestSchema.safeParse({ ...base, mode: 'repository' }).success).toBe(false);
    expect(reviewRequestSchema.safeParse({ ...base, repository: MAP }).success).toBe(false);
    expect(reviewRequestSchema.safeParse({ ...base, mode: 'files', repository: MAP }).success).toBe(
      false,
    );
    expect(
      reviewRequestSchema.safeParse({ ...base, mode: 'repository', repository: MAP }).success,
    ).toBe(true);
    // Requests without a mode stay valid (Phase 3 clients).
    expect(reviewRequestSchema.safeParse(base).success).toBe(true);
  });

  it('counts the map inside the 150,000-character context budget', () => {
    const chars = repositoryMapChars(MAP);
    const fill = (size: number) =>
      Array.from({ length: 3 }, (_, i) => ({
        path: `src/f${i}.ts`,
        content: 'x'.repeat(size / 3),
      }));
    const fits = reviewRequestSchema.safeParse({
      ...base,
      mode: 'repository',
      repository: MAP,
      context: fill(150_000 - chars - ((150_000 - chars) % 3)),
    });
    expect(fits.success).toBe(true);
    const over = reviewRequestSchema.safeParse({
      ...base,
      mode: 'repository',
      repository: MAP,
      context: fill(150_000 - 3 * Math.floor(chars / 6)),
    });
    expect(over.success).toBe(false);
    expect(over.error?.issues.map((issue) => issue.message)).toContain(
      'Context files and the repository map may total at most 150,000 characters',
    );
  });

  it('rejects the folder path of the changed file as a context file', () => {
    const result = reviewRequestSchema.safeParse({
      ...base,
      mode: 'repository',
      repository: MAP,
      context: [{ path: 'src/price.ts', content: 'x' }],
    });
    expect(result.success).toBe(false);
  });
});

describe('reviewRequestSchema with several changed files (Stage 8.3)', () => {
  const base = { original: 'a\n', modified: 'b\n', fileName: 'src/a.ts' };
  const change = (fileName: string, size = 1) => ({
    fileName,
    original: 'x'.repeat(size),
    modified: 'y'.repeat(size),
  });
  const messages = (body: unknown) =>
    reviewRequestSchema.safeParse(body).error?.issues.map((issue) => issue.message) ?? [];

  it('accepts up to 5 changed files with unique, valid paths', () => {
    expect(
      reviewRequestSchema.safeParse({
        ...base,
        additionalChanges: ['src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts'].map((path) =>
          change(path),
        ),
      }).success,
    ).toBe(true);
    expect(
      messages({
        ...base,
        additionalChanges: ['src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts', 'src/f.ts'].map((p) =>
          change(p),
        ),
      }),
    ).toContain('A review may include at most 5 changed files');
    expect(
      messages({ ...base, additionalChanges: [change('src/b.ts'), change('SRC/B.ts')] }),
    ).toContain('"SRC/B.ts" is listed more than once');
    expect(messages({ ...base, additionalChanges: [change('../b.ts')] }).length).toBeGreaterThan(0);
    expect(
      messages({ ...base, fileName: undefined, additionalChanges: [change('src/b.ts')] }),
    ).toContain('Reviewing several changed files needs a valid path for each of them');
  });

  it('keeps per-version limits and shares the existing 270,000-character maximum', () => {
    expect(messages({ ...base, additionalChanges: [change('src/b.ts', 60_001)] })).toContain(
      'AI review accepts at most 60,000 characters per version',
    );
    const big = (path: string) => change(path, 50_000);
    expect(
      messages({
        ...base,
        additionalChanges: [big('src/b.ts'), big('src/c.ts')],
        context: [0, 1].map((i) => ({ path: `src/ctx${i}.ts`, content: 'z'.repeat(40_000) })),
      }),
    ).toContain(
      'A review may send at most 270,000 characters in total (changed files, related files, and the repository map)',
    );
  });

  it('rejects a related file that is one of the changed files', () => {
    expect(
      messages({
        ...base,
        additionalChanges: [change('src/b.ts')],
        context: [{ path: 'src/b.ts', content: 'x' }],
      }),
    ).toContain('"src/b.ts" is the changed file itself; supply it as Version A/B, not as context');
  });
});
