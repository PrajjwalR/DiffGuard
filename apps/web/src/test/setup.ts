import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import type * as Highlighter from '../highlight/highlighter';

// Syntax highlighting is cosmetic and loads grammars asynchronously; tests render plain text.
vi.mock('../highlight/highlighter', async (importOriginal) => {
  const actual = await importOriginal<typeof Highlighter>();
  return { ...actual, highlight: () => new Promise<never>(() => undefined) };
});

// jsdom does not implement scrolling; every supported browser does.
Element.prototype.scrollIntoView = vi.fn();

afterEach(() => {
  cleanup();
});
