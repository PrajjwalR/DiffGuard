import ignore from 'ignore';

type Matcher = ReturnType<typeof ignore>;

/**
 * `.gitignore` rules from every folder scanned so far, applied like Git does:
 * each file's patterns are relative to its own folder, and deeper files take
 * precedence (a nested `!pattern` can re-include what a parent ignored). As in
 * Git, nothing inside an ignored folder can be re-included, because ignored
 * folders are never opened.
 *
 * Not covered: global excludes (`core.excludesFile`) and `.git/info/exclude`,
 * which a browser cannot read.
 */
export class GitignoreRules {
  private readonly layers: { base: string; matcher: Matcher }[] = [];

  /** Adds the rules of `<base>/.gitignore` (`base` is '' for the selected folder itself). */
  add(base: string, text: string): void {
    this.layers.push({ base, matcher: ignore({ allowRelativePaths: true }).add(text) });
    // Shallow folders first, so deeper rules are applied last and win.
    this.layers.sort((a, b) => depth(a.base) - depth(b.base));
  }

  isIgnored(path: string, isDirectory: boolean): boolean {
    let ignored = false;
    for (const { base, matcher } of this.layers) {
      if (base !== '' && !path.startsWith(`${base}/`)) continue;
      const relative = base === '' ? path : path.slice(base.length + 1);
      const result = matcher.test(isDirectory ? `${relative}/` : relative);
      if (result.ignored) ignored = true;
      else if (result.unignored) ignored = false;
    }
    return ignored;
  }

  get count(): number {
    return this.layers.length;
  }
}

const depth = (path: string) => (path === '' ? 0 : path.split('/').length);
