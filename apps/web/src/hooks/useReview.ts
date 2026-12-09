import type { ReviewRequest, ReviewResult } from '@ai-code-reviewer/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError, reviewCode } from '../api/client';

export type ReviewState =
  | { status: 'idle' }
  | { status: 'loading'; request: ReviewRequest; startedAt: number }
  /** `reviewId` increases with every review, so views can reset per result. */
  | { status: 'success'; request: ReviewRequest; result: ReviewResult; reviewId: number }
  | {
      status: 'error';
      request: ReviewRequest;
      message: string;
      retryable: boolean;
      /** API error code, e.g. `PROVIDER_AUTH_FAILED`, when the API sent one. */
      code?: string;
    };

/**
 * Runs AI reviews. Only one review runs at a time: starting another, cancelling,
 * or resetting aborts the request in flight (the API then stops the provider call).
 */
export function useReview() {
  const [state, setState] = useState<ReviewState>({ status: 'idle' });
  const inFlight = useRef<AbortController | null>(null);
  const reviewCount = useRef(0);

  useEffect(() => () => inFlight.current?.abort(), []);

  const review = useCallback((request: ReviewRequest) => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const reviewId = ++reviewCount.current;
    setState({ status: 'loading', request, startedAt: Date.now() });

    reviewCode(request, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        setState({ status: 'success', request, result, reviewId });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const isApiError = error instanceof ApiClientError;
        setState({
          status: 'error',
          request,
          message: isApiError ? error.message : 'Unexpected error during the review',
          retryable: isApiError ? error.retryable !== false : true,
          ...(isApiError ? { code: error.code } : {}),
        });
      },
    );
  }, []);

  const reset = useCallback(() => {
    inFlight.current?.abort();
    inFlight.current = null;
    setState({ status: 'idle' });
  }, []);

  return { state, review, reset };
}
