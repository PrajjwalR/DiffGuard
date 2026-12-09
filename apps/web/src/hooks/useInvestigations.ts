import type { InvestigateRequest, InvestigationResult } from '@ai-code-reviewer/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError, investigateFinding } from '../api/client';

export type InvestigationState =
  | { status: 'loading'; startedAt: number }
  | { status: 'success'; result: InvestigationResult }
  | { status: 'error'; message: string; retryable: boolean };

/**
 * Investigations of the findings of one review, by finding id. Each runs only
 * when the user clicks Investigate; several findings can be investigated at
 * once, one request per finding. A new review (`reviewId`) clears them and
 * aborts any in flight.
 */
export function useInvestigations(reviewId: number | null) {
  const [states, setStates] = useState<{
    reviewId: number | null;
    byFinding: ReadonlyMap<string, InvestigationState>;
  }>({ reviewId, byFinding: new Map() });
  const inFlight = useRef(new Map<string, AbortController>());

  const abortAll = useCallback(() => {
    for (const controller of inFlight.current.values()) controller.abort();
    inFlight.current.clear();
  }, []);

  useEffect(() => abortAll, [abortAll]);
  useEffect(() => {
    abortAll();
  }, [reviewId, abortAll]);

  // States of an older review are never shown for a new one.
  const byFinding = states.reviewId === reviewId ? states.byFinding : new Map();

  const set = useCallback(
    (findingId: string, state: InvestigationState | null) => {
      setStates((current) => {
        const next = new Map(current.reviewId === reviewId ? current.byFinding : []);
        if (state) next.set(findingId, state);
        else next.delete(findingId);
        return { reviewId, byFinding: next };
      });
    },
    [reviewId],
  );

  const investigate = useCallback(
    (request: InvestigateRequest) => {
      const findingId = request.finding.id;
      inFlight.current.get(findingId)?.abort();
      const controller = new AbortController();
      inFlight.current.set(findingId, controller);
      set(findingId, { status: 'loading', startedAt: Date.now() });
      investigateFinding(request, controller.signal).then(
        (result) => {
          if (controller.signal.aborted) return;
          inFlight.current.delete(findingId);
          set(findingId, { status: 'success', result });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          inFlight.current.delete(findingId);
          const isApiError = error instanceof ApiClientError;
          set(findingId, {
            status: 'error',
            message: isApiError ? error.message : 'Unexpected error during the investigation',
            retryable: isApiError ? error.retryable !== false : true,
          });
        },
      );
    },
    [set],
  );

  const cancel = useCallback(
    (findingId: string) => {
      inFlight.current.get(findingId)?.abort();
      inFlight.current.delete(findingId);
      set(findingId, null);
    },
    [set],
  );

  return { byFinding: byFinding as ReadonlyMap<string, InvestigationState>, investigate, cancel };
}
