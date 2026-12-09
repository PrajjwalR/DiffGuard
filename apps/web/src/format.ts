/** Numbers in UI copy: `12,345`. */
export const formatNumber = (value: number) => value.toLocaleString('en-US');

/** `1 file`, `3 files`. */
export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
