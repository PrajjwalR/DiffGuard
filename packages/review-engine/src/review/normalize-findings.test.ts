import { describe, expect, it } from 'vitest';
import { modelFinding } from '../test/fake-provider.js';
import { normalizeFindings } from './normalize-findings.js';

const code = {
  fileName: 'a.js',
  originalLines: ['const x = load();', 'if (x) run(x);'],
  modifiedLines: ['const x = load();', 'run(x);', 'save(x);'],
};

describe('normalizeFindings', () => {
  it('keeps exact locations that exist in the stated version', () => {
    const { findings } = normalizeFindings(
      [
        modelFinding({
          location: { side: 'modified', startLine: 2, endLine: 3 },
          evidence: 'run(x);',
        }),
      ],
      code,
    );
    expect(findings[0]?.location).toEqual({
      precision: 'exact',
      side: 'modified',
      startLine: 2,
      endLine: 3,
    });
  });

  it.each([
    [{ side: 'modified', startLine: 4, endLine: 4 }, 'beyond the file'],
    [{ side: 'original', startLine: 3, endLine: null }, 'beyond the original file'],
    [{ side: 'modified', startLine: 3, endLine: 1 }, 'reversed'],
    [{ side: 'modified', startLine: 0, endLine: 0 }, 'zero'],
    [{ side: 'modified', startLine: null, endLine: null }, 'missing'],
  ])('marks %j as unavailable (%s) instead of guessing', (location, _reason) => {
    const { findings } = normalizeFindings([modelFinding({ location, evidence: 'run(x);' })], code);
    expect(findings[0]?.location).toEqual({ precision: 'unavailable', side: location.side });
  });

  it('treats a missing endLine as a single-line location', () => {
    const { findings } = normalizeFindings(
      [
        modelFinding({
          location: { side: 'modified', startLine: 3, endLine: null },
          evidence: 'save(x);',
        }),
      ],
      code,
    );
    expect(findings[0]?.location).toMatchObject({ precision: 'exact', startLine: 3, endLine: 3 });
  });

  it('verifies evidence verbatim (ignoring whitespace) and flags invented code', () => {
    const { findings } = normalizeFindings(
      [
        modelFinding({ title: 'a', evidence: 'run(x);\n  save(x);' }),
        modelFinding({ title: 'b', evidence: 'deleteEverything();', category: 'security' }),
      ],
      code,
    );
    expect(findings.map((f) => [f.title, f.evidenceVerified])).toEqual([
      ['a', true],
      ['b', false],
    ]);
  });

  it('strips listing prefixes the model copied into evidence', () => {
    const { findings } = normalizeFindings(
      [modelFinding({ evidence: '2 | run(x);\n3 | save(x);' })],
      code,
    );
    expect(findings[0]).toMatchObject({ evidence: 'run(x);\nsave(x);', evidenceVerified: true });
  });

  it('drops and counts malformed findings without failing the rest', () => {
    const { findings, discarded } = normalizeFindings(
      [
        modelFinding({ evidence: 'run(x);' }),
        { title: 'broken' },
        modelFinding({ severity: 'blocker' }),
        modelFinding({ impact: '   ' }),
      ],
      code,
    );
    expect(findings).toHaveLength(1);
    expect(discarded).toBe(3);
  });

  it('removes duplicates, keeping the most severe', () => {
    const { findings, discarded } = normalizeFindings(
      [
        modelFinding({ severity: 'low', evidence: 'run(x);' }),
        modelFinding({ severity: 'high', evidence: 'run(x);' }),
      ],
      code,
    );
    expect(findings.map((f) => f.severity)).toEqual(['high']);
    expect(discarded).toBe(1);
  });

  it('orders by severity, then confidence, then line, and numbers ids in that order', () => {
    const { findings } = normalizeFindings(
      [
        modelFinding({ title: 'low', severity: 'low', evidence: 'save(x);', category: 'other' }),
        modelFinding({
          title: 'high-medium',
          severity: 'high',
          confidence: 'medium',
          evidence: 'load();',
          category: 'logic',
        }),
        modelFinding({
          title: 'high-high',
          severity: 'high',
          confidence: 'high',
          evidence: 'run(x);',
          category: 'edge_case',
        }),
      ],
      code,
    );
    expect(findings.map((f) => [f.id, f.title])).toEqual([
      ['F1', 'high-high'],
      ['F2', 'high-medium'],
      ['F3', 'low'],
    ]);
  });
});
