import { describe, expect, it } from 'vitest';
import { detectLanguage } from './language.js';

describe('detectLanguage', () => {
  it.each([
    ['app.ts', 'typescript'],
    ['src/components/Button.TSX', 'typescript'],
    ['C:\\repo\\main.py', 'python'],
    ['Dockerfile', 'dockerfile'],
    ['config.yml', 'yaml'],
  ])('detects %s as %s', (fileName, language) => {
    expect(detectLanguage(fileName)).toBe(language);
  });

  it.each(['README', '.gitignore', 'file.', 'header.h', 'archive.unknownext'])(
    'returns null for %s instead of guessing',
    (fileName) => {
      expect(detectLanguage(fileName)).toBeNull();
    },
  );
});
