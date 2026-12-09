import type { ProviderModel, UserProvider } from '@ai-code-reviewer/shared';
import { useSyncExternalStore } from 'react';

/**
 * The user's own AI provider key (Bring Your Own Key, ADR-057). Kept in this
 * tab's memory only: never written to localStorage, sessionStorage, cookies,
 * IndexedDB, or the URL. A reload, closing the tab, or "Remove key" forgets it.
 * The API client attaches it to AI requests only.
 */
export interface AiCredentials {
  provider: UserProvider;
  apiKey: string;
  model: string;
  /** Models the key can use, from the last key check. */
  models: readonly ProviderModel[];
}

let current: AiCredentials | null = null;
const listeners = new Set<() => void>();

export const aiKeyStore = {
  get: (): AiCredentials | null => current,
  set: (credentials: AiCredentials | null): void => {
    current = credentials;
    for (const listener of listeners) listener();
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
