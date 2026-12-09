import { describe, expect, it } from 'vitest';
import { splitLines } from './split-lines.js';

describe('splitLines', () => {
  it('returns no lines for empty text', () => {
    expect(splitLines('')).toEqual({ lines: [], lineEnding: 'none', endsWithNewline: false });
  });

  it('does not create an empty last line for a trailing newline', () => {
    expect(splitLines('a\nb\n')).toEqual({
      lines: ['a', 'b'],
      lineEnding: 'lf',
      endsWithNewline: true,
    });
  });

  it('keeps intentional blank lines', () => {
    expect(splitLines('a\n\nb').lines).toEqual(['a', '', 'b']);
    expect(splitLines('\n').lines).toEqual(['']);
  });

  it('normalizes CRLF and CR and reports the original style', () => {
    expect(splitLines('a\r\nb\r\n')).toMatchObject({ lines: ['a', 'b'], lineEnding: 'crlf' });
    expect(splitLines('a\rb')).toMatchObject({ lines: ['a', 'b'], lineEnding: 'cr' });
    expect(splitLines('a\r\nb\nc')).toMatchObject({ lines: ['a', 'b', 'c'], lineEnding: 'mixed' });
  });
});
