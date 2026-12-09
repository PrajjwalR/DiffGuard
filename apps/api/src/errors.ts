import type { ApiErrorResponse } from '@ai-code-reviewer/shared';
import type { FastifyInstance } from 'fastify';

/** An error that is safe to show to the client, with a stable machine-readable code. */
export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly retryable: boolean | undefined;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    options?: { retryable?: boolean; cause?: unknown },
  ) {
    super(message, { cause: options?.cause });
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.retryable = options?.retryable;
  }
}

function errorBody(code: string, message: string, retryable?: boolean): ApiErrorResponse {
  return { error: retryable === undefined ? { code, message } : { code, message, retryable } };
}

/** Public codes for 4xx errors Fastify raises itself, so `FST_*` internals never reach clients. */
const FRAMEWORK_CODE_BY_STATUS: Readonly<Record<number, string>> = {
  400: 'BAD_REQUEST',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
};

function statusCodeOf(error: unknown): number {
  if (
    typeof error === 'object' &&
    error !== null &&
    'statusCode' in error &&
    typeof error.statusCode === 'number' &&
    error.statusCode >= 400 &&
    error.statusCode < 600
  ) {
    return error.statusCode;
  }
  return 500;
}

function clientCodeOf(error: unknown, statusCode: number): string {
  if (error instanceof ApiError) return error.code;
  const code =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined;
  if (code === undefined || code.startsWith('FST_')) {
    return FRAMEWORK_CODE_BY_STATUS[statusCode] ?? 'REQUEST_ERROR';
  }
  return code;
}

/**
 * Makes every error and unknown route return the shared `ApiErrorResponse`
 * shape. `ApiError`s are client-safe by construction and pass through at any
 * status. Any other 5xx is masked and logged, so internal details never leak.
 */
export function registerErrorHandling(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) => {
    void reply
      .code(404)
      .send(errorBody('NOT_FOUND', `Route ${request.method} ${request.url} not found`));
  });

  app.setErrorHandler((error, request, reply) => {
    const statusCode = statusCodeOf(error);

    if (error instanceof ApiError) {
      if (statusCode >= 500) request.log.warn({ code: error.code }, 'Request failed');
      return reply.code(statusCode).send(errorBody(error.code, error.message, error.retryable));
    }

    if (statusCode >= 500) {
      request.log.error({ err: error }, 'Unhandled error');
      return reply.code(statusCode).send(errorBody('INTERNAL_ERROR', 'Internal server error'));
    }

    const message = error instanceof Error ? error.message : 'Request failed';
    return reply.code(statusCode).send(errorBody(clientCodeOf(error, statusCode), message));
  });
}
