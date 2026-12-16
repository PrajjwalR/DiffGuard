import type { ProviderCheckResponse } from '@ai-code-reviewer/shared';
import { ProviderError } from '@ai-code-reviewer/review-engine';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config.js';
import { ApiError } from '../errors.js';
import { listModels } from '../providers/models.js';
import { readUserKey } from '../providers/user-keys.js';
import { abortOnDisconnect } from './review.js';

const CHECK_TIMEOUT_MS = 20_000;

/** Provider failures while checking a key, worded for the person who owns the key. */
function toCheckError(error: unknown): unknown {
  if (!(error instanceof ProviderError)) return error;
  switch (error.kind) {
    case 'auth':
      return new ApiError(
        401,
        'INVALID_API_KEY',
        'The provider rejected this API key. Check that you copied the whole key and that it is active.',
        { retryable: false, cause: error },
      );
    case 'quota':
      return new ApiError(
        402,
        'PROVIDER_QUOTA_EXCEEDED',
        'The key is valid, but the provider account has no credit or quota left.',
        { retryable: false, cause: error },
      );
    case 'rate_limited':
      return new ApiError(
        429,
        'RATE_LIMITED',
        'The provider is rate limiting this key. Try again shortly.',
        {
          retryable: true,
          cause: error,
        },
      );
    case 'aborted':
      return new ApiError(504, 'TIMEOUT', 'Checking the key took too long. Try again.', {
        retryable: true,
        cause: error,
      });
    case 'bad_request':
      return new ApiError(
        400,
        'PROVIDER_REQUEST_REJECTED',
        'The provider rejected the key check.',
        {
          retryable: false,
          cause: error,
        },
      );
    default:
      return new ApiError(
        503,
        'PROVIDER_UNAVAILABLE',
        'The provider is temporarily unavailable. Try again shortly.',
        {
          retryable: true,
          cause: error,
        },
      );
  }
}

/**
 * `POST /api/provider/check` (ADR-057): proves a user's key works by listing
 * the models it can use (free with every supported provider, ADR-063). Only with user
 * keys: a server-key deployment has nothing for users to check.
 */
export function registerProviderRoutes(
  app: FastifyInstance,
  /** The configuration when users bring their own keys; `null` with a server key. */
  userKeys: AppConfig | null,
): void {
  app.post('/api/provider/check', async (request, reply): Promise<ProviderCheckResponse> => {
    if (!userKeys) {
      throw new ApiError(409, 'SERVER_KEY_MODE', 'This server uses its own AI provider key.', {
        retryable: false,
      });
    }
    const credentials = readUserKey(request);
    const controller = new AbortController();
    const release = abortOnDisconnect(reply, controller);
    const timeout = setTimeout(() => {
      controller.abort();
    }, CHECK_TIMEOUT_MS);
    try {
      const models = await listModels(userKeys, credentials, controller.signal);
      // Counts only: never the key.
      request.log.info(
        { providerCheck: { provider: credentials.provider, models: models.length } },
        'Key checked',
      );
      return { provider: credentials.provider, models };
    } catch (error) {
      throw toCheckError(
        controller.signal.aborted && !(error instanceof ProviderError)
          ? new ProviderError('aborted', 'Check timed out', { cause: error })
          : error,
      );
    } finally {
      clearTimeout(timeout);
      release();
    }
  });
}
