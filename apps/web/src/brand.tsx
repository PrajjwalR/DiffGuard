import { GitCompareArrows } from 'lucide-react';

/** Product identity in one place: change the name, links, and mark here only. */
export const BRAND = {
  name: 'DiffGuard',
  /** Used on very narrow screens. */
  shortName: 'DiffGuard',
  tagline: 'Evidence-backed AI review of code changes',
  repositoryUrl: 'https://github.com/PrajjwalR/DiffGuard',
  docsUrl: 'https://github.com/PrajjwalR/DiffGuard#readme',
  securityUrl: 'https://github.com/PrajjwalR/DiffGuard/blob/main/SECURITY.md',
  privacyPath: '/privacy.html',
} as const;

/** Placeholder mark (an icon on the accent gradient), easy to swap for a real logo. */
export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <span className="brand-mark" style={{ width: size, height: size }} aria-hidden>
      <GitCompareArrows size={Math.round(size * 0.57)} />
    </span>
  );
}
