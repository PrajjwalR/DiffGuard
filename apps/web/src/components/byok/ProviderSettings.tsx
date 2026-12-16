import { PROVIDER_LABEL, USER_PROVIDERS } from '@ai-code-reviewer/shared';
import type { ProviderModel, UserProvider } from '@ai-code-reviewer/shared';
import {
  ArrowRightLeft,
  CircleCheck,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  LoaderCircle,
  Lock,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { ApiClientError, checkProviderKey } from '../../api/client';
import { aiKeyStore, useAiKeys } from '../../byok/key-store';
import { PROVIDER_DISPLAY, isModelId, pickModel } from '../../byok/providers';
import { Badge } from '../../ui/Badge';
import { Button, IconButton } from '../../ui/Button';
import { Callout } from '../../ui/Callout';
import { ModelPicker } from './ModelPicker';
import styles from './ProviderSettings.module.css';

type CheckState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'ok'; models: readonly ProviderModel[] }
  | { kind: 'error'; message: string };

/** The provider's monogram, the same shape for every provider (no third-party logos). */
export function ProviderIcon({
  provider,
  size = 'md',
}: {
  provider: UserProvider;
  size?: 'sm' | 'md';
}) {
  return (
    <span className={`${styles.icon} ${styles[`icon-${size}`]}`} aria-hidden>
      {PROVIDER_DISPLAY[provider].monogram}
    </span>
  );
}

/**
 * AI provider settings for Bring Your Own Key (ADR-057, ADR-063): choose one
 * of ten providers, check a key (listing its models, free), pick a model, and
 * use, switch, replace, or remove keys. Keys live in this tab's memory only and
 * are never shown again once added.
 */
export function ProviderSettings({
  suggested,
  onClose,
}: {
  /** The server's suggested provider and model (from `/api/health`). */
  suggested: { provider: UserProvider; model: string } | null;
  onClose: () => void;
}) {
  const { keys, active } = useAiKeys();
  const [provider, setProvider] = useState<UserProvider>(active ?? suggested?.provider ?? 'gemini');
  const [key, setKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [check, setCheck] = useState<CheckState>({ kind: 'idle' });
  const [model, setModel] = useState('');
  const dialog = useRef<HTMLDivElement>(null);
  const keyInput = useRef<HTMLInputElement>(null);
  const useButton = useRef<HTMLButtonElement>(null);
  const abort = useRef<AbortController | null>(null);
  const titleId = useId();
  const keyId = useId();
  const keyHelpId = useId();

  const saved = keys[provider];
  const label = PROVIDER_LABEL[provider];
  const display = PROVIDER_DISPLAY[provider];

  useEffect(() => {
    const previous = document.activeElement;
    keyInput.current?.focus();
    return () => {
      abort.current?.abort();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  // Esc closes the dialog wherever focus is (a button that was disabled while checking drops it).
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  // After a check, move focus to what comes next: "Use this key" on success (the model is
  // preselected; a focused native <select> would swallow Esc), the key field on failure.
  useEffect(() => {
    if (check.kind === 'ok') useButton.current?.focus();
    if (check.kind === 'error') keyInput.current?.focus();
  }, [check.kind]);

  // A new provider or key needs a new check.
  const resetCheck = () => {
    abort.current?.abort();
    setCheck({ kind: 'idle' });
    setModel('');
  };

  const chooseProvider = (next: UserProvider) => {
    setProvider(next);
    setKey('');
    setShowKey(false);
    resetCheck();
  };

  const runCheck = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = key.trim();
    if (!trimmed) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setCheck({ kind: 'checking' });
    try {
      const result = await checkProviderKey(provider, trimmed, controller.signal);
      if (result.models.length === 0) {
        setCheck({
          kind: 'error',
          message: 'The key works, but it cannot use any model that can review code.',
        });
        return;
      }
      setCheck({ kind: 'ok', models: result.models });
      setModel(
        pickModel(
          provider,
          result.models,
          suggested?.provider === provider ? suggested.model : null,
        ),
      );
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setCheck({
        kind: 'error',
        message: error instanceof ApiClientError ? error.message : 'The key could not be checked.',
      });
    }
  };

  const useKey = () => {
    if (check.kind !== 'ok' || !isModelId(model)) return;
    aiKeyStore.save({ provider, apiKey: key.trim(), model, models: check.models });
    setKey('');
    onClose();
  };

  const removeKey = () => {
    aiKeyStore.remove(provider);
    setKey('');
    resetCheck();
    keyInput.current?.focus();
  };

  // Keep focus inside the dialog.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab' || !dialog.current) return;
    const focusable = [
      ...dialog.current.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]',
      ),
    ].filter(
      (element) =>
        !(element instanceof HTMLInputElement && element.type === 'radio' && !element.checked),
    );
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  return (
    <div className={styles.backdrop} onClick={onClose}>
      <div
        ref={dialog}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => {
          event.stopPropagation();
        }}
        onKeyDown={onKeyDown}
      >
        <header className={styles.head}>
          <KeyRound size={16} aria-hidden />
          <h2 id={titleId} className={styles.title}>
            AI provider
          </h2>
          <IconButton aria-label="Close AI provider settings" onClick={onClose}>
            <X size={16} aria-hidden />
          </IconButton>
        </header>

        <div className={styles.body}>
          <p className={styles.intro}>
            Reviews use your own API key, and your provider bills you directly. Keys stay in this
            tab&rsquo;s memory: they are never saved, and the active key is sent only with AI
            requests, which our server forwards to your provider.{' '}
            <a href="/privacy.html" target="_blank" rel="noopener">
              How your code and key are handled
            </a>
          </p>

          <fieldset className={styles.providers}>
            <legend className={styles.label}>Provider</legend>
            <div className={styles.providerGrid}>
              {USER_PROVIDERS.map((option) => {
                const hasKey = Boolean(keys[option]);
                return (
                  <label
                    key={option}
                    className={styles.providerOption}
                    data-selected={option === provider || undefined}
                  >
                    <input
                      type="radio"
                      name="ai-provider"
                      className="visually-hidden"
                      value={option}
                      checked={option === provider}
                      onChange={() => {
                        chooseProvider(option);
                      }}
                    />
                    <ProviderIcon provider={option} />
                    <span className={styles.providerText}>
                      <span className={styles.providerName}>{PROVIDER_LABEL[option]}</span>
                      <span className={styles.providerTagline}>
                        {option === active
                          ? 'In use for reviews'
                          : hasKey
                            ? 'Key added'
                            : PROVIDER_DISPLAY[option].tagline}
                      </span>
                    </span>
                    {option === active && (
                      <CircleCheck size={15} className={styles.ok} aria-hidden />
                    )}
                  </label>
                );
              })}
            </div>
          </fieldset>

          {saved && (
            <section className={styles.current} aria-label={`${label} key`}>
              <div className={styles.currentHead}>
                <p className={styles.currentLine}>
                  <CircleCheck size={15} aria-hidden className={styles.ok} />
                  <span>
                    {provider === active ? 'Using your ' : 'You added a '}
                    <strong>{label}</strong> key
                  </span>
                </p>
                <Badge tone="neutral">
                  <Lock size={11} aria-hidden /> Hidden
                </Badge>
              </div>
              {saved.models.length > 0 && (
                <ModelPicker
                  key={provider}
                  models={saved.models}
                  value={saved.model}
                  onChange={(next) => {
                    if (isModelId(next)) aiKeyStore.setModel(provider, next);
                  }}
                />
              )}
              <div className={styles.actions}>
                {provider !== active && (
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<ArrowRightLeft size={14} aria-hidden />}
                    onClick={() => {
                      aiKeyStore.activate(provider);
                    }}
                  >
                    Use {label} for reviews
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Trash2 size={14} aria-hidden />}
                  onClick={removeKey}
                >
                  Remove key
                </Button>
              </div>
            </section>
          )}

          <form className={styles.form} onSubmit={(event) => void runCheck(event)}>
            <div className={styles.field}>
              <label htmlFor={keyId} className={styles.label}>
                {saved ? 'Replace with a new key' : `${label} API key`}
              </label>
              <div className={styles.keyRow}>
                <input
                  ref={keyInput}
                  id={keyId}
                  className={`${styles.input} ${styles.mono}`}
                  type={showKey ? 'text' : 'password'}
                  name="ai-provider-key"
                  value={key}
                  onChange={(event) => {
                    setKey(event.target.value);
                    if (check.kind !== 'idle') resetCheck();
                  }}
                  // Not "off": browsers ignore it on password fields and fill in the site password.
                  autoComplete="new-password"
                  data-1p-ignore
                  data-lpignore="true"
                  data-bwignore
                  spellCheck={false}
                  autoCapitalize="off"
                  aria-describedby={keyHelpId}
                  aria-invalid={check.kind === 'error'}
                />
                <IconButton
                  aria-label={showKey ? 'Hide key' : 'Show key'}
                  aria-pressed={showKey}
                  onClick={() => {
                    setShowKey((shown) => !shown);
                  }}
                >
                  {showKey ? <EyeOff size={15} aria-hidden /> : <Eye size={15} aria-hidden />}
                </IconButton>
              </div>
              <p id={keyHelpId} className={styles.help}>
                <a href={display.keyPage} target="_blank" rel="noopener noreferrer">
                  Create a {label} key
                </a>{' '}
                · Checking lists the models the key can use; it does not cost anything.
              </p>
            </div>

            {display.note && (
              <p className={styles.providerNote}>
                <Info size={13} aria-hidden /> {display.note}
              </p>
            )}

            <Button
              type="submit"
              variant="secondary"
              disabled={key.trim() === '' || check.kind === 'checking'}
              icon={
                check.kind === 'checking' ? (
                  <LoaderCircle size={14} className={styles.spin} aria-hidden />
                ) : undefined
              }
            >
              {check.kind === 'checking' ? 'Checking…' : 'Check key'}
            </Button>
          </form>

          <div aria-live="polite">
            {check.kind === 'error' && (
              <Callout tone="danger" title="The key could not be used">
                <p>{check.message}</p>
              </Callout>
            )}
            {check.kind === 'ok' && (
              <div className={styles.result}>
                <p className={styles.currentLine}>
                  <CircleCheck size={15} aria-hidden className={styles.ok} />
                  <span>
                    The key works: {check.models.length}{' '}
                    {check.models.length === 1 ? 'model' : 'models'} available.
                  </span>
                </p>
                <ModelPicker
                  models={check.models}
                  value={model}
                  onChange={setModel}
                  label={saved ? 'Model for the new key' : 'Model'}
                />
                <Button
                  ref={useButton}
                  variant="primary"
                  onClick={useKey}
                  disabled={!isModelId(model)}
                >
                  Use this key
                </Button>
              </div>
            )}
          </div>

          <p className={styles.note}>
            <Lock size={12} aria-hidden /> Never stored in your browser, in cookies, or on our
            server. Reloading the page, closing the tab, or signing out forgets every key.
          </p>
        </div>
      </div>
    </div>
  );
}
