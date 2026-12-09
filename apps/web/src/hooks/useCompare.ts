import type { CompareRequest, DiffResult } from '@ai-code-reviewer/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError, compareCode } from '../api/client';
import type { ExtraChange } from '../changes/change-set';

/**
 * `extras` are the other files of a multi-file change (Stage 8.3), compared in
 * the same step; `extraResults` are their diffs, in the same order.
 */
export type CompareState =
  | { status: 'idle' }
  | { status: 'loading'; request: CompareRequest; extras: readonly ExtraChange[] }
  | {
      status: 'success';
      request: CompareRequest;
      result: DiffResult;
      extras: readonly ExtraChange[];
      extraResults: readonly DiffResult[];
    }
  | { status: 'error'; request: CompareRequest; extras: readonly ExtraChange[]; message: string };

/**
 * Runs comparisons against the API. Starting a new comparison aborts any
 * in-flight one, so a slow earlier response can never overwrite a newer result.
 */
export function useCompare() {
  const [state, setState] = useState<CompareState>({ status: 'idle' });
  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => () => inFlight.current?.abort(), []);

  const compare = useCallback((request: CompareRequest, extras: readonly ExtraChange[] = []) => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setState({ status: 'loading', request, extras });

    Promise.all([
      compareCode(request, controller.signal),
      ...extras.map((change) =>
        compareCode(
          {
            original: change.original,
            modified: change.modified,
            fileName: change.fileName,
            wordDiff: request.wordDiff ?? true,
          },
          controller.signal,
        ),
      ),
    ]).then(
      ([result, ...extraResults]) => {
        if (controller.signal.aborted || !result) return;
        setState({ status: 'success', request, result, extras, extraResults });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const message =
          error instanceof ApiClientError ? error.message : 'Unexpected error while comparing';
        setState({ status: 'error', request, extras, message });
      },
    );
  }, []);

  return { state, compare };
}
