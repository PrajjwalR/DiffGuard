import { describe, expect, it } from 'vitest';
import { COMPARE_LIMITS, compareRequestSchema, countLines } from './compare.js';

describe('countLines', () => {
  it.each([
    ['', 0],
    ['a', 1],
    ['a\n', 1],
    ['a\nb', 2],
    ['a\nb\n', 2],
    ['a\r\nb\r\n', 2],
    ['a\rb', 2],
    ['\n', 1],
    ['\n\n', 2],
  ])('counts %j as %i line(s)', (text, expected) => {
    expect(countLines(text)).toBe(expected);
  });
});

describe('compareRequestSchema', () => {
  it('accepts minimal input, including empty versions', () => {
    expect(compareRequestSchema.parse({ original: '', modified: 'x' })).toEqual({
      original: '',
      modified: 'x',
    });
  });

  it('trims optional metadata', () => {
    const parsed = compareRequestSchema.parse({
      original: 'a',
      modified: 'b',
      fileName: '  src/app.ts ',
      language: ' typescript ',
    });
    expect(parsed.fileName).toBe('src/app.ts');
    expect(parsed.language).toBe('typescript');
  });

  it('rejects missing versions', () => {
    expect(compareRequestSchema.safeParse({ original: 'a' }).success).toBe(false);
  });

  it('rejects unknown fields', () => {
    expect(
      compareRequestSchema.safeParse({ original: 'a', modified: 'b', extra: true }).success,
    ).toBe(false);
  });

  it('rejects a version over the character limit', () => {
    const tooLong = 'x'.repeat(COMPARE_LIMITS.maxCharsPerVersion + 1);
    expect(compareRequestSchema.safeParse({ original: tooLong, modified: '' }).success).toBe(false);
  });

  it('rejects a version over the line limit but accepts exactly the limit', () => {
    const atLimit = 'x\n'.repeat(COMPARE_LIMITS.maxLinesPerVersion);
    const overLimit = atLimit + 'x';
    expect(compareRequestSchema.safeParse({ original: atLimit, modified: '' }).success).toBe(true);
    expect(compareRequestSchema.safeParse({ original: overLimit, modified: '' }).success).toBe(
      false,
    );
  });

  it('rejects out-of-range contextLines', () => {
    expect(
      compareRequestSchema.safeParse({ original: '', modified: '', contextLines: 21 }).success,
    ).toBe(false);
    expect(
      compareRequestSchema.safeParse({ original: '', modified: '', contextLines: -1 }).success,
    ).toBe(false);
  });

  it('rejects a blank fileName', () => {
    expect(
      compareRequestSchema.safeParse({ original: '', modified: '', fileName: '   ' }).success,
    ).toBe(false);
  });
});
