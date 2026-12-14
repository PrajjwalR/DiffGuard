import type { ProviderModel, UserProvider } from '@ai-code-reviewer/shared';
import { useSyncExternalStore } from 'react';

/**
 * The user's own AI provider keys (Bring Your Own Key, ADR-057, ADR-063): at
 * most one per provider, one of them active. Kept in this tab's memory only:
 * never written to localStorage, sessionStorage, cookies, IndexedDB, or the
 * URL. A reload, closing the tab, signing out, or "Remove key" forgets them.
 * The API client attaches the active key to AI requests only.
 */
export interface AiCredentials {
  provider: UserProvider;
  apiKey: string;
  model: string;
  /** Models the key can use, from the last key check. */
  models: readonly ProviderModel[];
}

export interface AiKeysState {
  keys: Readonly<Partial<Record<UserProvider, AiCredentials>>>;
  active: UserProvider | null;
}

const EMPTY: AiKeysState = { keys: {}, active: null };
let state: AiKeysState = EMPTY;
const listeners = new Set<() => void>();

function update(next: AiKeysState): void {
  state = next;
  for (const listener of listeners) listener();
}

export const aiKeyStore = {
  /** The active provider's credentials, used for AI requests. */
  get: (): AiCredentials | null => (state.active ? (state.keys[state.active] ?? null) : null),
  state: (): AiKeysState => state,
  /** Adds or replaces the key for its provider and makes it the active one. */
  save: (credentials: AiCredentials): void => {
    update({
      keys: { ...state.keys, [credentials.provider]: credentials },
      active: credentials.provider,
    });
  },
  /** Switches AI requests to another provider whose key is already in memory. */
  activate: (provider: UserProvider): void => {
    if (state.keys[provider]) update({ ...state, active: provider });
  },
  setModel: (provider: UserProvider, model: string): void => {
    const credentials = state.keys[provider];
    if (credentials)
      update({ ...state, keys: { ...state.keys, [provider]: { ...credentials, model } } });
  },
  /** Forgets one provider's key; another remembered key, if any, becomes active. */
  remove: (provider: UserProvider): void => {
    const keys = { ...state.keys };
    delete keys[provider];
    const remaining = Object.keys(keys) as UserProvider[];
    const active = state.active === provider ? (remaining[0] ?? null) : state.active;
    update({ keys, active });
  },
  /** Forgets every key (sign-out, account deletion). */
  clear: (): void => {
    update(EMPTY);
  },
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export function useAiCredentials(): AiCredentials | null {
  return useSyncExternalStore(aiKeyStore.subscribe, aiKeyStore.get);
}

export function useAiKeys(): AiKeysState {
  return useSyncExternalStore(aiKeyStore.subscribe, aiKeyStore.state);
}
