import type { ContextSummary, ReviewRequest } from '@ai-code-reviewer/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError, prepareContext } from '../api/client';

export type ContextCheckState =
  | { status: 'idle' }
  | { status: 'loading'; request: ReviewRequest }
  | { status: 'success'; request: ReviewRequest; summary: ContextSummary }
  | { status: 'error'; request: ReviewRequest; message: string };

/**
 * Asks the API how supplied context files relate to the change. No AI call is
 * involved. A newer check aborts an older one; `reset` clears the result.
 */
export function useContextCheck() {
  const [state, setState] = useState<ContextCheckState>({ status: 'idle' });
  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => () => inFlight.current?.abort(), []);

  const check = useCallback((request: ReviewRequest) => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setState({ status: 'loading', request });

    prepareContext(request, controller.signal).then(
      (summary) => {
        if (controller.signal.aborted) return;
        setState({ status: 'success', request, summary });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const message =
          error instanceof ApiClientError
            ? error.message
            : 'Unexpected error while checking context';
        setState({ status: 'error', request, message });
      },
    );
  }, []);

  const reset = useCallback(() => {
    inFlight.current?.abort();
    inFlight.current = null;
    setState({ status: 'idle' });
  }, []);

  return { state, check, reset };
}
