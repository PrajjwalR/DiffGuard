/**
 * The built-in "Try an example": a discount refactor with three real bugs and
 * the related files that reveal their impact. Loaded only when the user asks.
 */
const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

const ORIGINAL = lines(
  "import { roundCents } from './money';",
  '',
  'export interface Discount {',
  '  code: string;',
  '  percent: number;',
  '}',
  '',
  'export function calculateDiscount(price: number, percent: number): number {',
  '  if (percent < 0 || percent > 100) {',
  '    throw new RangeError(`Invalid discount: ${percent}`);',
  '  }',
  '  return roundCents(price * (1 - percent / 100));',
  '}',
  '',
  'export function applyCodes(price: number, codes: Discount[]): number {',
  '  return codes.reduce((total, code) => calculateDiscount(total, code.percent), price);',
  '}',
  '',
  'export function parseCode(input: string): string {',
  '  return input.trim().toUpperCase();',
  '}',
  '',
  "export function formatPrice(value: number, currency = 'USD'): string {",
  "  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(value);",
  '}',
);

const MODIFIED = ORIGINAL.replace('  if (percent < 0 || percent > 100) {', '  if (percent < 0) {')
  .replace(
    'throw new RangeError(`Invalid discount: ${percent}`);',
    'throw new Error(`Discount must be positive: ${percent}`);',
  )
  .replace('price * (1 - percent / 100)', 'price * (percent / 100)')
  .replace(
    'calculateDiscount(total, code.percent), price);',
    'calculateDiscount(total, code.percent));',
  )
  .replace('input.trim().toUpperCase()', 'input.toUpperCase()');

export const DISCOUNT_EXAMPLE = {
  fileName: 'src/pricing.ts',
  original: ORIGINAL,
  modified: MODIFIED,
  related: [
    {
      path: 'src/cart.ts',
      content: lines(
        "import { applyCodes, calculateDiscount, type Discount } from './pricing';",
        "import type { CartLine } from './types';",
        '',
        'export function checkoutTotal(lines: CartLine[], seasonalPercent: number): number {',
        '  const subtotal = lines.reduce((sum, line) => sum + line.price * line.quantity, 0);',
        '  const discounted = calculateDiscount(subtotal, seasonalPercent);',
        '  return discounted + shippingFor(discounted);',
        '}',
        '',
        'export function totalWithCodes(subtotal: number, codes: Discount[]): number {',
        '  return applyCodes(subtotal, codes);',
        '}',
        '',
        'function shippingFor(amount: number): number {',
        '  return amount >= 50 ? 0 : 5;',
        '}',
      ),
    },
    {
      path: 'src/pricing.test.ts',
      content: lines(
        "import { applyCodes, calculateDiscount } from './pricing';",
        '',
        "describe('calculateDiscount', () => {",
        "  it('applies 20% off', () => {",
        '    expect(calculateDiscount(100, 20)).toBe(80);',
        '  });',
        '',
        "  it('rejects discounts above 100%', () => {",
        '    expect(() => calculateDiscount(100, 120)).toThrow(RangeError);',
        '  });',
        '});',
        '',
        "it('returns the price when no codes apply', () => {",
        '  expect(applyCodes(50, [])).toBe(50);',
        '});',
      ),
    },
    {
      path: 'src/types.ts',
      content: lines(
        'export interface CartLine {',
        '  sku: string;',
        '  price: number;',
        '  quantity: number;',
        '}',
      ),
    },
    { path: 'src/version.ts', content: lines("export const VERSION = '1.4.2';") },
  ],
} as const;
