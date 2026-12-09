import {
  apiErrorResponseSchema,
  contextSummarySchema,
  diffResultSchema,
  healthResponseSchema,
  investigationResultSchema,
  reviewResultSchema,
} from '@ai-code-reviewer/shared';
import type {
  CompareRequest,
  ContextSummary,
  DiffResult,
  HealthResponse,
  InvestigateRequest,
  InvestigationResult,
  ReviewRequest,
  ReviewResult,
} from '@ai-code-reviewer/shared';
import type { z } from 'zod';

/** Thrown for any failed API call: network failure, non-2xx status, or malformed body. */
export class ApiClientError extends Error {
  readonly status: number | undefined;
  readonly code: string;
  /** From the API when it says; otherwise network failures are assumed retryable. */
  readonly retryable: boolean | undefined;

  constructor(message: string, code: string, status?: number, retryable?: boolean) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  signal?: AbortSignal | undefined;
}

/**
 * Calls the API and validates the JSON body against `schema`. Responses are
 * never trusted blindly: a body that doesn't match the shared contract is an
 * error, not silently-wrong data. Aborts are rethrown unchanged.
 */
async function requestJson<T>(
  path: string,
  schema: z.ZodType<T>,
  { method = 'GET', body, signal }: RequestOptions = {},
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: body === undefined ? null : JSON.stringify(body),
      signal: signal ?? null,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiClientError('Could not reach the API', 'NETWORK_ERROR', undefined, true);
  }

  const responseBody: unknown = await response.json().catch(() => undefined);

  if (!response.ok) {
    const parsedError = apiErrorResponseSchema.safeParse(responseBody);
    if (parsedError.success) {
      const { code, message, retryable } = parsedError.data.error;
      throw new ApiClientError(message, code, response.status, retryable);
    }
    throw new ApiClientError(
      `Request failed with status ${response.status}`,
      'HTTP_ERROR',
      response.status,
    );
  }

  const parsed = schema.safeParse(responseBody);
  if (!parsed.success) {
    throw new ApiClientError(
      'API returned an unexpected response',
      'INVALID_RESPONSE',
      response.status,
    );
  }
  return parsed.data;
}

export function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return requestJson('/api/health', healthResponseSchema, { signal });
}

export function compareCode(request: CompareRequest, signal?: AbortSignal): Promise<DiffResult> {
  return requestJson('/api/compare', diffResultSchema, { method: 'POST', body: request, signal });
}

/** Runs an AI review. Only ever called from an explicit user action. */
export function reviewCode(request: ReviewRequest, signal?: AbortSignal): Promise<ReviewResult> {
  return requestJson('/api/review', reviewResultSchema, { method: 'POST', body: request, signal });
}

/** Shows what a review would include. Free: the API makes no AI call for this. */
export function prepareContext(
  request: ReviewRequest,
  signal?: AbortSignal,
): Promise<ContextSummary> {
  return requestJson('/api/context/prepare', contextSummarySchema, {
    method: 'POST',
    body: request,
    signal,
  });
}

/** Investigates one finding (one AI call). Only ever called from an explicit user action. */
export function investigateFinding(
  request: InvestigateRequest,
  signal?: AbortSignal,
): Promise<InvestigationResult> {
  return requestJson('/api/investigate', investigationResultSchema, {
    method: 'POST',
    body: request,
    signal,
  });
}
