import { GitCompareArrows } from 'lucide-react';

/**
 * Product identity in one place. "AI Code Change Reviewer" is a working name:
 * change `BRAND` and `BrandMark` here when the final name and logo exist.
 */
export const BRAND = {
  name: 'AI Code Change Reviewer',
  /** Used on very narrow screens. */
  shortName: 'Code Change Reviewer',
} as const;

/** Placeholder mark (an icon on the accent gradient), easy to swap for a real logo. */
export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <span className="brand-mark" style={{ width: size, height: size }} aria-hidden>
      <GitCompareArrows size={Math.round(size * 0.57)} />
    </span>
  );
}
