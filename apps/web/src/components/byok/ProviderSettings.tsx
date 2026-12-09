import { PROVIDER_LABEL, USER_PROVIDERS } from '@ai-code-reviewer/shared';
import type { ProviderModel, UserProvider } from '@ai-code-reviewer/shared';
import { CircleCheck, Eye, EyeOff, KeyRound, LoaderCircle, Lock, Trash2, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { ApiClientError, checkProviderKey } from '../../api/client';
import { aiKeyStore, useAiCredentials } from '../../byok/key-store';
import { Button, IconButton } from '../../ui/Button';
import { Callout } from '../../ui/Callout';
import { SegmentedControl } from '../../ui/SegmentedControl';
import styles from './ProviderSettings.module.css';

/** Where each provider's users create a key. */
const KEY_PAGE: Readonly<Record<UserProvider, string>> = {
  gemini: 'https://aistudio.google.com/apikey',
  anthropic: 'https://console.anthropic.com/settings/keys',
};

type CheckState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'ok'; models: readonly ProviderModel[] }
  | { kind: 'error'; message: string };

/** The model to preselect: the server's suggestion if the key can use it, else a fast one. */
function pickModel(models: readonly ProviderModel[], suggested: string | null): string {
  if (suggested && models.some((model) => model.id === suggested)) return suggested;
  return models.find((model) => /flash|sonnet/i.test(model.id))?.id ?? models[0]?.id ?? '';
}

/**
 * AI provider settings for Bring Your Own Key (ADR-057): choose a provider,
 * check a key (listing its models, free), pick a model, and use, change, or
 * remove the key. The key lives in this tab's memory only and is never shown
 * again once it is in use.
 */
export function ProviderSettings({
  suggested,
  onClose,
}: {
  /** The server's suggested provider and model (from `/api/health`). */
  suggested: { provider: UserProvider; model: string } | null;
  onClose: () => void;
}) {
  const credentials = useAiCredentials();
  const [provider, setProvider] = useState<UserProvider>(
    credentials?.provider ?? suggested?.provider ?? 'gemini',
  );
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
  const modelId = useId();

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
      setModel(pickModel(result.models, suggested?.provider === provider ? suggested.model : null));
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setCheck({
        kind: 'error',
        message: error instanceof ApiClientError ? error.message : 'The key could not be checked.',
      });
    }
  };

  const useKey = () => {
    if (check.kind !== 'ok' || !model) return;
    aiKeyStore.set({ provider, apiKey: key.trim(), model, models: check.models });
    setKey('');
    onClose();
  };

  const removeKey = () => {
    aiKeyStore.set(null);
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
    ];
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

  const currentModels = credentials?.models ?? [];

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
            Reviews use your own API key, and your provider bills you directly. The key stays in
            this tab&rsquo;s memory: it is never saved, and it is sent only with AI requests, which
            our server forwards to your provider.{' '}
            <a href="/privacy.html" target="_blank" rel="noopener">
              How your code and key are handled
            </a>
          </p>

          {credentials && (
            <section className={styles.current} aria-label="Key in use">
              <p className={styles.currentLine}>
                <CircleCheck size={15} aria-hidden className={styles.ok} />
                <span>
                  Using your <strong>{PROVIDER_LABEL[credentials.provider]}</strong> key
                </span>
              </p>
              {currentModels.length > 0 && (
                <label className={styles.field}>
                  <span className={styles.label}>Model</span>
                  <select
                    className={styles.select}
                    value={credentials.model}
                    onChange={(event) => {
                      aiKeyStore.set({ ...credentials, model: event.target.value });
                    }}
                  >
                    {currentModels.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label} ({option.id})
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <Button
                variant="ghost"
                size="sm"
                icon={<Trash2 size={14} aria-hidden />}
                onClick={removeKey}
              >
                Remove key
              </Button>
            </section>
          )}

          <form className={styles.form} onSubmit={(event) => void runCheck(event)}>
            <SegmentedControl
              label="Provider"
              value={provider}
              onChange={(next) => {
                setProvider(next);
                resetCheck();
              }}
              options={USER_PROVIDERS.map((value) => ({ value, label: PROVIDER_LABEL[value] }))}
            />

            <div className={styles.field}>
              <label htmlFor={keyId} className={styles.label}>
                {credentials ? 'Replace with a new key' : `${PROVIDER_LABEL[provider]} API key`}
              </label>
              <div className={styles.keyRow}>
                <input
                  ref={keyInput}
                  id={keyId}
                  className={styles.input}
                  type={showKey ? 'text' : 'password'}
                  value={key}
                  onChange={(event) => {
                    setKey(event.target.value);
                    if (check.kind !== 'idle') resetCheck();
                  }}
                  autoComplete="off"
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
                <a href={KEY_PAGE[provider]} target="_blank" rel="noopener noreferrer">
                  Create a {PROVIDER_LABEL[provider]} key
                </a>{' '}
                · Checking lists the models the key can use; it does not cost anything.
              </p>
            </div>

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
                <div className={styles.field}>
                  <label htmlFor={modelId} className={styles.label}>
                    Model
                  </label>
                  <select
                    id={modelId}
                    className={styles.select}
                    value={model}
                    onChange={(event) => {
                      setModel(event.target.value);
                    }}
                  >
                    {check.models.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label} ({option.id})
                      </option>
                    ))}
                  </select>
                </div>
                <Button ref={useButton} variant="primary" onClick={useKey} disabled={!model}>
                  Use this key
                </Button>
              </div>
            )}
          </div>

          <p className={styles.note}>
            <Lock size={12} aria-hidden /> Never stored in your browser, in cookies, or on our
            server. Reloading the page or closing the tab forgets it.
          </p>
        </div>
      </div>
    </div>
  );
}
