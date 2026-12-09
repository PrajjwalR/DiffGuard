import type { HealthResponse } from '@ai-code-reviewer/shared';
import { useEffect, useState } from 'react';
import { ApiClientError, fetchHealth } from '../api/client';

export type HealthState =
  | { kind: 'loading' }
  | { kind: 'online'; health: HealthResponse }
  | { kind: 'offline'; message: string };

/** API reachability and the AI provider/model the server is configured with. */
export function useHealth(): HealthState {
  const [state, setState] = useState<HealthState>({ kind: 'loading' });
  useEffect(() => {
    const controller = new AbortController();
    fetchHealth(controller.signal).then(
      (health) => {
        setState({ kind: 'online', health });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          kind: 'offline',
          message: error instanceof ApiClientError ? error.message : 'Unexpected error',
        });
      },
    );
    return () => {
      controller.abort();
    };
  }, []);
  return state;
}

const PROVIDER_LABEL: Readonly<Record<string, string>> = {
  anthropic: 'Anthropic',
  gemini: 'Gemini',
};

/** Display name for a provider id from the server, e.g. `gemini` → `Gemini`. */
export const providerLabel = (provider: string) =>
  PROVIDER_LABEL[provider] ?? provider.charAt(0).toUpperCase() + provider.slice(1);
