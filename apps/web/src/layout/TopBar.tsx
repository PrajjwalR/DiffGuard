import { PROVIDER_LABEL } from '@ai-code-reviewer/shared';
import type { AiCredentials } from '../byok/key-store';
import { Moon, Sun } from 'lucide-react';
import type { ReactNode } from 'react';
import { BRAND, BrandMark } from '../brand';
import type { HealthState } from '../hooks/useHealth';
import { providerLabel } from '../hooks/useHealth';
import type { Theme } from '../theme/useTheme';
import { IconButton } from '../ui/Button';
import styles from './TopBar.module.css';

/** API and AI provider status, from `GET /api/health` (never sample data). */
function ProviderStatus({
  health,
  credentials,
  onOpenKeySettings,
}: {
  health: HealthState;
  credentials: AiCredentials | null;
  onOpenKeySettings: (() => void) | undefined;
}) {
  if (health.kind === 'loading') {
    return (
      <span className={styles.status} data-state="loading" role="status">
        <span className={styles.dot} aria-hidden /> Checking API…
      </span>
    );
  }
  if (health.kind === 'offline') {
    return (
      <span className={styles.status} data-state="offline" role="status" title={health.message}>
        <span className={styles.dot} aria-hidden /> API unavailable
        <span className="visually-hidden"> — {health.message}</span>
      </span>
    );
  }
  const ai = health.health.ai;
  // Bring Your Own Key (ADR-057): the status is the way into the user's key settings.
  if (ai?.keySource === 'user' && onOpenKeySettings) {
    return (
      <button
        type="button"
        className={`${styles.status} ${styles.statusButton}`}
        data-state={credentials ? 'online' : 'warning'}
        onClick={onOpenKeySettings}
        aria-haspopup="dialog"
        // Named explicitly: on narrow screens the visible text is hidden.
        aria-label={
          credentials
            ? `AI provider settings. Using your key: ${PROVIDER_LABEL[credentials.provider]} ${credentials.model}`
            : 'Add your API key'
        }
      >
        <span className={styles.dot} aria-hidden />
        {credentials ? (
          <>
            <span className={styles.provider}>{PROVIDER_LABEL[credentials.provider]}</span>
            <span className={styles.model}>{credentials.model}</span>
          </>
        ) : (
          <span className={styles.provider}>Add your API key</span>
        )}
      </button>
    );
  }
  const state = ai && !ai.configured ? 'warning' : 'online';
  return (
    <span
      className={styles.status}
      data-state={state}
      role="status"
      title={ai ? `${providerLabel(ai.provider)} · ${ai.model}` : undefined}
    >
      <span className={styles.dot} aria-hidden />
      {ai ? (
        <>
          <span className="visually-hidden">API online. AI provider: </span>
          <span className={styles.provider}>{providerLabel(ai.provider)}</span>
          {ai.configured ? (
            <span className={styles.model}>{ai.model}</span>
          ) : (
            <span className={styles.model}>not configured</span>
          )}
        </>
      ) : (
        <span>API online</span>
      )}
    </span>
  );
}

export function TopBar({
  health,
  theme,
  onToggleTheme,
  credentials = null,
  onOpenKeySettings,
  account,
}: {
  health: HealthState;
  theme: Theme;
  onToggleTheme: () => void;
  /** The user's own key, when the server uses user keys (ADR-057). */
  credentials?: AiCredentials | null;
  onOpenKeySettings?: (() => void) | undefined;
  /** The signed-in user's menu (ADR-059). */
  account?: ReactNode;
}) {
  return (
    <header className={styles.topbar}>
      <div className={styles.brand}>
        <a href="/" className={styles.home} aria-label={`${BRAND.name} home`}>
          <BrandMark />
        </a>
        {/* The page's only level-one heading; screen readers always hear the full name. */}
        <h1 className={styles.name}>
          <span className={styles.full}>{BRAND.name}</span>
          <span className={styles.short} aria-hidden>
            {BRAND.shortName}
          </span>
        </h1>
      </div>
      <div className={styles.right}>
        <ProviderStatus
          health={health}
          credentials={credentials}
          onOpenKeySettings={onOpenKeySettings}
        />
        <IconButton
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
          onClick={onToggleTheme}
        >
          {theme === 'dark' ? <Sun size={16} aria-hidden /> : <Moon size={16} aria-hidden />}
        </IconButton>
        {account}
      </div>
    </header>
  );
}
