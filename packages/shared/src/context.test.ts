import { describe, expect, it } from 'vitest';
import {
  CONTEXT_LIMITS,
  contextFilesSchema,
  contextPathProblem,
  looksBinary,
  normalizeContextPath,
} from './context.js';
import { reviewRequestSchema, reviewFindingSchema } from './review.js';

describe('normalizeContextPath', () => {
  it.each([
    ['  src/a.ts  ', 'src/a.ts'],
    ['./src/a.ts', 'src/a.ts'],
    ['././src//lib\\\\a.ts', 'src/lib/a.ts'],
    ['src\\a.ts', 'src/a.ts'],
  ])('normalizes %j to %j', (input, expected) => {
    expect(normalizeContextPath(input)).toBe(expected);
  });
});

describe('contextPathProblem', () => {
  it.each([
    'src/cart.ts',
    'cart.test.tsx',
    'app/models/user.py',
    'pkg/@scope/types.d.ts',
    'Dockerfile',
    'include/util.h',
    'notes/design (v2).md',
  ])('accepts %j', (path) => {
    expect(contextPathProblem(path)).toBeNull();
  });

  it.each([
    ['', /required/],
    ['../secrets.ts', /"\." or "\.\."/],
    ['src/../../etc/passwd.txt', /"\." or "\.\."/],
    ['/etc/passwd.txt', /relative/],
    ['C:/Windows/win.ini.txt', /relative/],
    ['src/<script>.ts', /may only contain/],
    ['src/a"b.ts', /may only contain/],
    ['src/a\u0000.ts', /may only contain/],
    ['src/ /a.ts', /empty segment/],
    ['image.png', /Unsupported file type "\.png"/],
    ['archive.zip', /Unsupported file type "\.zip"/],
    ['.env', /could not be determined/],
    ['README', /could not be determined/],
    [`${'a'.repeat(CONTEXT_LIMITS.maxPathLength)}.ts`, /at most/],
  ])('rejects %j', (path, problem) => {
    expect(contextPathProblem(path)).toMatch(problem);
  });
});

describe('looksBinary', () => {
  it('flags NUL characters', () => {
    expect(looksBinary('PNG\u0000\u0001')).toBe(true);
    expect(looksBinary('const a = 1;\n')).toBe(false);
  });
});

describe('contextFilesSchema', () => {
  const file = (path: string, content = 'x') => ({ path, content });

  it('normalizes paths', () => {
    expect(contextFilesSchema.parse([file('./src\\a.ts')])).toEqual([file('src/a.ts')]);
  });

  it('rejects unsafe paths, binary content, and oversized files', () => {
    expect(contextFilesSchema.safeParse([file('../a.ts')]).success).toBe(false);
    expect(contextFilesSchema.safeParse([file('a.ts', 'ab\u0000c')]).success).toBe(false);
    expect(
      contextFilesSchema.safeParse([file('a.ts', 'x'.repeat(CONTEXT_LIMITS.maxCharsPerFile + 1))])
        .success,
    ).toBe(false);
  });

  it('limits the number of files', () => {
    const files = Array.from({ length: CONTEXT_LIMITS.maxFiles + 1 }, (_, i) => file(`f${i}.ts`));
    const result = contextFilesSchema.safeParse(files);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/At most 20 context files/);
  });

  it('limits the total size', () => {
    const big = 'x'.repeat(CONTEXT_LIMITS.maxCharsPerFile);
    const files = [file('a.ts', big), file('b.ts', big), file('c.ts', big), file('d.ts', 'x')];
    const result = contextFilesSchema.safeParse(files);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/total at most 150,000/);
  });

  it('rejects duplicate paths, ignoring case and normalization', () => {
    const result = contextFilesSchema.safeParse([file('src/A.ts'), file('./src/a.ts')]);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({
      path: [1, 'path'],
      message: expect.stringMatching(/Duplicate path/) as unknown,
    });
  });
});

describe('reviewRequestSchema with context', () => {
  it('accepts a request without context (Phase 2 shape)', () => {
    expect(reviewRequestSchema.safeParse({ original: 'a', modified: 'b' }).success).toBe(true);
  });

  it('accepts context files', () => {
    const parsed = reviewRequestSchema.parse({
      original: 'a',
      modified: 'b',
      fileName: 'src/price.ts',
      context: [{ path: 'src/cart.ts', content: 'import { price } from "./price";' }],
    });
    expect(parsed.context).toHaveLength(1);
  });

  it('rejects the changed file supplied again as context', () => {
    const result = reviewRequestSchema.safeParse({
      original: 'a',
      modified: 'b',
      fileName: './src/price.ts',
      context: [{ path: 'src/Price.ts', content: 'x' }],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['context', 0, 'path']);
  });
});

describe('reviewFindingSchema backward compatibility', () => {
  it('accepts a Phase 2 finding and fills the new fields', () => {
    const phase2 = {
      id: 'F1',
      title: 't',
      severity: 'high',
      category: 'logic',
      summary: 's',
      explanation: 'e',
      whyIncorrect: 'w',
      trigger: 't',
      impact: 'i',
      fileName: 'a.ts',
      location: { precision: 'exact', side: 'modified', startLine: 1, endLine: 1 },
      evidence: 'x',
      evidenceVerified: true,
      remediation: 'r',
      confidence: 'high',
    };
    expect(reviewFindingSchema.parse(phase2)).toMatchObject({
      origin: 'changed_file',
      related: [],
    });
  });
});
