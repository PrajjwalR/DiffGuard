import {
  REPOSITORY_MAP_LIMITS,
  repositoryMapChars,
  repositoryMapSchema,
} from '@ai-code-reviewer/shared';
import { describe, expect, it } from 'vitest';
import { buildRepositoryMap } from './repository-map.js';
import { scanFolder } from './scan.js';
import { fromDirectoryHandle } from './sources.js';
import { buildDependencyGraph, suggestRelatedFiles } from './suggest.js';
import type { Suggestion, SuggestionResult } from './suggest.js';
import { fakeHandle, newAccess } from './test-folder.js';

const suggestion = (path: string, overrides: Partial<Suggestion> = {}): Suggestion => ({
  path,
  step: 1,
  score: 90,
  reasons: [{ kind: 'imports-change', text: 'Imports the changed file', uncertain: false }],
  uncertain: false,
  role: 'source',
  status: 'selectable',
  chars: 100,
  possibleSecrets: 0,
  ...overrides,
});

const result = (suggestions: Suggestion[], changedPath = 'src/price.ts'): SuggestionResult => ({
  changedPath,
  language: 'javascript',
  suggestions,
  changedImports: { missing: [], excluded: [], packages: [], computed: [] },
  limited: false,
});

describe('buildRepositoryMap', () => {
  it('lists suggestions in rank order with their relations and availability', () => {
    const map = buildRepositoryMap(
      result([
        suggestion('src/cart.ts', {
          reasons: [
            { kind: 'imports-change', text: '', uncertain: true, note: 'alias' },
            { kind: 'imports-change', text: '', uncertain: false },
            { kind: 'imported-by-change', text: '', uncertain: false },
            { kind: 'types-imported-by-change', text: '', uncertain: false },
          ],
        }),
        suggestion('src/deploy.ts', { status: 'blocked' }),
        suggestion('src/big.ts', { status: 'too-long' }),
        suggestion('src/api.ts', {
          step: 2,
          role: 'source',
          reasons: [{ kind: 'step-two-importer', text: '', uncertain: false, via: 'src/cart.ts' }],
        }),
      ]),
    );
    expect(map).toEqual({
      changedPath: 'src/price.ts',
      entries: [
        {
          path: 'src/cart.ts',
          role: 'source',
          availability: 'available',
          relations: [
            // An uncertain and a certain reason of the same kind: certain.
            { kind: 'imports_changed_file', via: null, uncertain: false },
            // Value and type-only imports are the same relation.
            { kind: 'imported_by_changed_file', via: null, uncertain: false },
          ],
        },
        expect.objectContaining({ path: 'src/deploy.ts', availability: 'blocked' }),
        expect.objectContaining({ path: 'src/big.ts', availability: 'too_long' }),
        {
          path: 'src/api.ts',
          role: 'source',
          availability: 'available',
          relations: [{ kind: 'imports_related', via: 'src/cart.ts', uncertain: false }],
        },
      ],
      omittedEntries: 0,
    });
    expect(repositoryMapSchema.safeParse(map).success).toBe(true);
  });

  it('skips paths the API would reject and returns null when nothing is left', () => {
    expect(buildRepositoryMap(result([suggestion('src/a"b.ts')]))).toBeNull();
    expect(buildRepositoryMap(result([suggestion('src/a.ts')], 'bad<path>.ts'))).toBeNull();
    const map = buildRepositoryMap(result([suggestion('src/a"b.ts'), suggestion('src/ok.ts')]));
    expect(map?.entries.map((entry) => entry.path)).toEqual(['src/ok.ts']);
    expect(map?.omittedEntries).toBe(1);
  });

  it('stays within 8,000 characters and 200 entries, counting the omitted line', () => {
    const many = Array.from({ length: 400 }, (_, i) =>
      suggestion(`src/${String(i).padStart(3, '0')}.ts`),
    );
    const map = buildRepositoryMap(result(many));
    expect(map).not.toBeNull();
    if (!map) return;
    expect(repositoryMapChars(map)).toBeLessThanOrEqual(REPOSITORY_MAP_LIMITS.maxChars);
    expect(map.entries.length).toBeLessThanOrEqual(REPOSITORY_MAP_LIMITS.maxEntries);
    expect(map.entries.length + map.omittedEntries).toBe(400);
    expect(map.entries[0]?.path).toBe('src/000.ts');
    expect(repositoryMapSchema.safeParse(map).success).toBe(true);
  });

  it('fits a smaller budget when the context files leave less room', () => {
    const many = Array.from({ length: 50 }, (_, i) => suggestion(`src/file-${i}.ts`));
    const map = buildRepositoryMap(result(many), 500);
    expect(map && repositoryMapChars(map)).toBeLessThanOrEqual(500);
    expect(buildRepositoryMap(result(many), 40)).toBeNull();
  });

  it('builds a valid map from a real scan, without file contents', async () => {
    const scanned = await scanFolder(
      fromDirectoryHandle(
        fakeHandle(
          'shop',
          {
            src: {
              'price.ts': "import { round } from './round';\nexport const price = () => round(1);",
              'round.ts': 'export const round = (n: number) => n; // SECRET-LOOKING TEXT',
              'cart.ts': "import { price } from './price';\nexport const total = price();",
              'cart.test.ts': "import { total } from './cart';\ntest('t', () => total);",
            },
          },
          newAccess(),
        ),
      ),
    );
    const graph = buildDependencyGraph(scanned.result);
    const map = buildRepositoryMap(suggestRelatedFiles(graph, { path: 'src/price.ts' }));
    expect(repositoryMapSchema.parse(map)).toEqual(map);
    expect(map?.entries.map((entry) => entry.path)).toEqual([
      'src/round.ts',
      'src/cart.ts',
      'src/cart.test.ts',
    ]);
    expect(JSON.stringify(map)).not.toContain('SECRET-LOOKING');
  });
});
