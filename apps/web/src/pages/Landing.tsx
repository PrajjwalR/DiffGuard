import {
  ArrowRight,
  BookOpen,
  Code,
  FolderTree,
  GitCompareArrows,
  GitPullRequest,
  KeyRound,
  Lock,
  Moon,
  ScanSearch,
  SearchCheck,
  ShieldCheck,
  Sparkles,
  Sun,
  UserRound,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { isAuthConfigured } from '../auth/config';
import { BRAND, BrandMark } from '../brand';
import { Link, useLocation } from '../router';
import { useTheme } from '../theme/useTheme';
import { buttonClassName, IconButton } from '../ui/Button';
import { Callout } from '../ui/Callout';
import styles from './Landing.module.css';

const FEATURES: readonly { icon: ReactNode; title: string; body: string }[] = [
  {
    icon: <GitCompareArrows size={18} aria-hidden />,
    title: 'Precise diffs',
    body: 'Unified or split view with syntax highlighting and word-level changes, for one file or a whole change set.',
  },
  {
    icon: <Sparkles size={18} aria-hidden />,
    title: 'Evidence-backed review',
    body: 'Each finding has a severity, the exact lines, and a quote from your code. Quotes that do not match your code are flagged, never hidden.',
  },
  {
    icon: <SearchCheck size={18} aria-hidden />,
    title: 'Investigate a finding',
    body: 'One click asks the AI to confirm or refute a finding. A verdict needs evidence that is verified against your code.',
  },
  {
    icon: <FolderTree size={18} aria-hidden />,
    title: 'Related files and folders',
    body: 'Add callers, types, and tests, or open a local project folder. Folders are scanned in your browser; only files you add are sent.',
  },
  {
    icon: <GitPullRequest size={18} aria-hidden />,
    title: 'Git and pull requests',
    body: 'Load a change from local Git history or a GitHub pull request. Both are read by your browser, read-only.',
  },
  {
    icon: <ShieldCheck size={18} aria-hidden />,
    title: 'Security focus',
    body: 'An optional security-focused review, and common credential formats are detected before anything leaves your computer.',
  },
];

const STEPS: readonly { title: string; body: string }[] = [
  {
    title: 'Load a change',
    body: 'Paste two versions, drop files, or pick a Git commit or pull request.',
  },
  {
    title: 'Add context',
    body: 'Optionally include related files so the review can follow calls across files.',
  },
  {
    title: 'Review and verify',
    body: 'Get findings linked to the lines, then investigate any you doubt.',
  },
];

/** A static picture of the product. Illustrative content, hidden from assistive technology. */
function ProductIllustration() {
  return (
    <figure className={styles.visual} aria-hidden>
      <div className={styles.window}>
        <div className={styles.windowBar}>
          <span />
          <span />
          <span />
          <code>pricing.ts</code>
        </div>
        <pre className={styles.code}>
          <span className={styles.line}>
            <i>12</i> {'export function finalPrice(order: Order) {'}
          </span>
          <span className={`${styles.line} ${styles.del}`}>
            <i>13</i>− {'  const discount = order.coupon ? 0.1 : 0;'}
          </span>
          <span className={`${styles.line} ${styles.add}`}>
            <i>13</i>+ {'  const discount = order.coupon?.rate ?? 0.1;'}
          </span>
          <span className={styles.line}>
            <i>14</i> {'  return order.total * (1 - discount);'}
          </span>
          <span className={styles.line}>
            <i>15</i> {'}'}
          </span>
        </pre>
        <div className={styles.finding}>
          <span className={styles.severity}>High</span>
          <div>
            <strong>Every order now gets a 10% discount</strong>
            <span>
              Line 13 · without a coupon, <code>?? 0.1</code> still applies the default rate.
            </span>
          </div>
          <span className={styles.evidence}>
            <b />
            <b />
            <b />
            Strong
          </span>
        </div>
      </div>
      <figcaption>Illustration</figcaption>
    </figure>
  );
}

export function Landing() {
  const { theme, toggle } = useTheme();
  const accounts = isAuthConfigured();
  const deleted = useLocation().search.get('account') === 'deleted';

  const primaryCta = accounts ? (
    <Link to="/signup" className={buttonClassName('primary', 'lg')}>
      Get started free <ArrowRight size={16} aria-hidden />
    </Link>
  ) : (
    <Link to="/app" className={buttonClassName('primary', 'lg')}>
      Open the reviewer <ArrowRight size={16} aria-hidden />
    </Link>
  );

  return (
    <div className={styles.page}>
      <header className={styles.nav}>
        <Link to="/" className={styles.brand} aria-label={`${BRAND.name} home`}>
          <BrandMark />
          <span>{BRAND.name}</span>
        </Link>
        <nav aria-label="Main" className={styles.links}>
          <a href="#features">Features</a>
          <a href="#privacy">Privacy</a>
          <a href={BRAND.docsUrl}>Docs</a>
          <a href={BRAND.repositoryUrl}>GitHub</a>
        </nav>
        <div className={styles.actions}>
          <IconButton
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
            onClick={toggle}
          >
            {theme === 'dark' ? <Sun size={16} aria-hidden /> : <Moon size={16} aria-hidden />}
          </IconButton>
          {accounts ? (
            <>
              <Link to="/login" className={buttonClassName('ghost', 'sm')}>
                Log in
              </Link>
              <Link to="/signup" className={buttonClassName('primary', 'sm')}>
                Sign up
              </Link>
            </>
          ) : (
            <Link to="/app" className={buttonClassName('primary', 'sm')}>
              Open app
            </Link>
          )}
        </div>
      </header>

      <main>
        {deleted && (
          <div className={styles.notice}>
            <Callout tone="success" role="status" title="Your account was deleted.">
              Your sign-in details are gone. Thank you for trying {BRAND.name}.
            </Callout>
          </div>
        )}

        <section className={styles.hero} aria-labelledby="hero-title">
          <div className={styles.heroText}>
            <p className={styles.eyebrow}>Open source · MIT · Bring your own key</p>
            <h1 id="hero-title">Review code changes with evidence, not guesses.</h1>
            <p className={styles.lead}>
              {BRAND.name} shows exactly what changed, then asks the AI provider you choose to
              review it. Every finding points at the lines it is about and is checked against your
              code before you see it.
            </p>
            <div className={styles.ctas}>
              {primaryCta}
              <a href={BRAND.repositoryUrl} className={buttonClassName('secondary', 'lg')}>
                <Code size={16} aria-hidden /> View on GitHub
              </a>
            </div>
            <p className={styles.fine}>
              Free to use. Your AI provider bills you directly, only for the reviews you run.
            </p>
          </div>
          <ProductIllustration />
        </section>

        <section id="features" className={styles.section} aria-labelledby="features-title">
          <p className={styles.kicker}>Features</p>
          <h2 id="features-title">Everything a careful reviewer would check</h2>
          <ul className={styles.grid}>
            {FEATURES.map((feature) => (
              <li key={feature.title} className={styles.card}>
                <span className={styles.icon}>{feature.icon}</span>
                <h3>{feature.title}</h3>
                <p>{feature.body}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className={styles.section} aria-labelledby="how-title">
          <p className={styles.kicker}>How it works</p>
          <h2 id="how-title">Three steps from change to verified findings</h2>
          <ol className={styles.steps}>
            {STEPS.map((step) => (
              <li key={step.title}>
                <strong>{step.title}</strong>
                <span>{step.body}</span>
              </li>
            ))}
          </ol>
        </section>

        <section className={styles.section} aria-labelledby="providers-title">
          <p className={styles.kicker}>AI providers</p>
          <h2 id="providers-title">Your provider, your key, your bill</h2>
          <div className={styles.providers}>
            <div className={styles.card}>
              <span className={styles.icon}>
                <Sparkles size={18} aria-hidden />
              </span>
              <h3>Ten providers</h3>
              <p>
                OpenAI, Anthropic Claude, Google Gemini, OpenRouter, DeepSeek, xAI Grok, Mistral AI,
                Groq, Together AI, and Fireworks AI. Add keys for several and switch at any time.
              </p>
            </div>
            <div className={styles.card}>
              <span className={styles.icon}>
                <ScanSearch size={18} aria-hidden />
              </span>
              <h3>Live model lists</h3>
              <p>
                Checking a key lists the models it can use, straight from the provider. Some free
                tiers may use inputs for training, so use a paid tier for private code.
              </p>
            </div>
            <div className={`${styles.card} ${styles.byok}`}>
              <span className={styles.icon}>
                <KeyRound size={18} aria-hidden />
              </span>
              <h3>Bring your own key</h3>
              <p>
                Add your API key in the app. It stays in your browser tab&rsquo;s memory, is never
                stored, and {BRAND.name} never pays for or sees your AI usage.
              </p>
            </div>
          </div>
        </section>

        <section id="privacy" className={styles.section} aria-labelledby="privacy-title">
          <p className={styles.kicker}>Privacy</p>
          <h2 id="privacy-title">Built to keep your code and keys yours</h2>
          <ul className={styles.privacy}>
            <li>
              <Lock size={16} aria-hidden />
              <span>
                <strong>Your API key stays in the tab.</strong> It is kept in memory only, sent only
                with AI requests, and never stored or logged. Reloading forgets it.
              </span>
            </li>
            <li>
              <Code size={16} aria-hidden />
              <span>
                <strong>Code is sent only when you click.</strong> It goes through our server to
                your provider and is never stored. Folders and Git history are read in your browser.
              </span>
            </li>
            <li>
              <UserRound size={16} aria-hidden />
              <span>
                <strong>Your account is just a sign-in.</strong> Firebase Authentication keeps your
                email and sign-in method. No code, reviews, or keys are linked to it, and you can
                delete it at any time.
              </span>
            </li>
            <li>
              <BookOpen size={16} aria-hidden />
              <span>
                <strong>Open source.</strong> Every claim here can be checked in the code on GitHub.
              </span>
            </li>
          </ul>
          <p>
            <a href={BRAND.privacyPath} className={styles.textLink}>
              Read the privacy and security page <ArrowRight size={14} aria-hidden />
            </a>
          </p>
        </section>

        <section className={styles.final} aria-labelledby="final-title">
          <h2 id="final-title">Start reviewing in a minute</h2>
          <p>Create an account, add your provider key, and review your first change.</p>
          <div className={styles.ctas}>{primaryCta}</div>
        </section>
      </main>

      <footer className={styles.footer}>
        <span>
          © 2026 {BRAND.name} · <a href={`${BRAND.repositoryUrl}/blob/main/LICENSE`}>MIT License</a>
        </span>
        <nav aria-label="Footer">
          <a href={BRAND.privacyPath}>Privacy</a>
          <a href={BRAND.docsUrl}>Docs</a>
          <a href={BRAND.securityUrl}>Security</a>
          <a href={BRAND.repositoryUrl}>GitHub</a>
        </nav>
      </footer>
    </div>
  );
}
