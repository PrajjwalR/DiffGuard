import {
  AI_KEY_HEADERS,
  apiErrorResponseSchema,
  contextSummarySchema,
  diffResultSchema,
  healthResponseSchema,
  investigationResultSchema,
  providerCheckResponseSchema,
  reviewResultSchema,
} from '@ai-code-reviewer/shared';
import type {
  CompareRequest,
  ContextSummary,
  DiffResult,
  HealthResponse,
  InvestigateRequest,
  InvestigationResult,
  ProviderCheckResponse,
  ReviewRequest,
  ReviewResult,
  UserProvider,
} from '@ai-code-reviewer/shared';
import type { z } from 'zod';
import { aiKeyStore } from '../byok/key-store';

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

/** Returns the signed-in user's ID token (`null` when signed out); `forceRefresh` skips the cache. */
type AuthTokenProvider = (forceRefresh: boolean) => Promise<string | null>;

let authTokenProvider: AuthTokenProvider | null = null;

/**
 * Set by the auth provider (ADR-060): every API call then carries the user's
 * Firebase ID token as `Authorization: Bearer …`. Unset in local mode.
 */
export function setAuthTokenProvider(provider: AuthTokenProvider | null): void {
  authTokenProvider = provider;
}

/** API codes that mean "the token was refused"; one retry with a fresh token is worth it. */
const STALE_TOKEN_CODES = new Set(['INVALID_TOKEN', 'EMAIL_NOT_VERIFIED']);

async function authorization(forceRefresh: boolean): Promise<Record<string, string>> {
  if (!authTokenProvider) return {};
  let token: string | null;
  try {
    token = await authTokenProvider(forceRefresh);
  } catch {
    throw new ApiClientError(
      'Could not confirm your sign-in. Check your connection and try again.',
      'AUTH_UNAVAILABLE',
      undefined,
      true,
    );
  }
  return token ? { Authorization: `Bearer ${token}` } : {};
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  signal?: AbortSignal | undefined;
  /** Extra headers, e.g. the user's own AI key (ADR-057). */
  headers?: Record<string, string>;
}

/** The user's key headers for an AI request, if they brought a key (ADR-057). */
function aiKeyHeaders(): Record<string, string> {
  const credentials = aiKeyStore.get();
  if (!credentials) return {};
  return {
    [AI_KEY_HEADERS.provider]: credentials.provider,
    [AI_KEY_HEADERS.apiKey]: credentials.apiKey,
    [AI_KEY_HEADERS.model]: credentials.model,
  };
}

/**
 * Calls the API and validates the JSON body against `schema`. Responses are
 * never trusted blindly: a body that doesn't match the shared contract is an
 * error, not silently-wrong data. Aborts are rethrown unchanged.
 */
async function requestJson<T>(
  path: string,
  schema: z.ZodType<T>,
  options: RequestOptions = {},
  retriedWithFreshToken = false,
): Promise<T> {
  const { method = 'GET', body, signal, headers: extraHeaders = {} } = options;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...extraHeaders,
    ...(await authorization(retriedWithFreshToken)),
  };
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
      // An expired token or a just-verified email: get a fresh token and try once more.
      if (authTokenProvider && !retriedWithFreshToken && STALE_TOKEN_CODES.has(code)) {
        return requestJson(path, schema, options, true);
      }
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
  return requestJson('/api/review', reviewResultSchema, {
    method: 'POST',
    body: request,
    signal,
    headers: aiKeyHeaders(),
  });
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
    headers: aiKeyHeaders(),
  });
}

/**
 * Checks a key by listing the models it can use (free with every supported
 * provider). The key goes in a header, never in the URL or body.
 */
export function checkProviderKey(
  provider: UserProvider,
  apiKey: string,
  signal?: AbortSignal,
): Promise<ProviderCheckResponse> {
  return requestJson('/api/provider/check', providerCheckResponseSchema, {
    method: 'POST',
    signal,
    headers: { [AI_KEY_HEADERS.provider]: provider, [AI_KEY_HEADERS.apiKey]: apiKey },
  });
}
