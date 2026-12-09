import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CodeText } from './CodeText';

describe('CodeText', () => {
  it('renders plain text without tokens or changes', () => {
    const { container } = render(<CodeText text="const a = 1;" />);
    expect(container.textContent).toBe('const a = 1;');
    expect(container.querySelector('span')).toBeNull();
  });

  it('combines syntax tokens with changed ranges, splitting tokens at boundaries', () => {
    const tokens = [
      { content: 'return ', dark: '#f00', light: '#a00' },
      { content: 'a + b', dark: '#0f0', light: '#0a0' },
      { content: ';', dark: '#fff', light: '#000' },
    ];
    const { container } = render(
      <CodeText
        text="return a + b;"
        tokens={tokens}
        changes={[{ start: 9, end: 10 }]}
        changeKind="removed"
      />,
    );
    expect(container.textContent).toBe('return a + b;');
    expect([...container.querySelectorAll('.word-removed')].map((e) => e.textContent)).toEqual([
      '+',
    ]);
    const plus = container.querySelector('.word-removed') as HTMLElement;
    expect(plus.style.getPropertyValue('--tk-dark')).toBe('#0f0');
  });

  it('ignores tokens that do not match the text', () => {
    const { container } = render(
      <CodeText text="abc" tokens={[{ content: 'xyz', dark: '#f00', light: '#a00' }]} />,
    );
    expect(container.textContent).toBe('abc');
    expect(container.querySelector('.tk')).toBeNull();
  });
});
