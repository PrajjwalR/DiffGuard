export type ReviewErrorCode =
  | 'PROVIDER_NOT_CONFIGURED'
  | 'PROVIDER_AUTH_FAILED'
  | 'PROVIDER_QUOTA_EXCEEDED'
  | 'RATE_LIMITED'
  | 'PROVIDER_UNAVAILABLE'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'MODEL_REFUSED'
  | 'OUTPUT_TRUNCATED'
  | 'PROVIDER_REQUEST_REJECTED'
  | 'INVALID_MODEL_OUTPUT';

/** Whether repeating the same review later might succeed. */
const RETRYABLE: Readonly<Record<ReviewErrorCode, boolean>> = {
  PROVIDER_NOT_CONFIGURED: false,
  PROVIDER_AUTH_FAILED: false,
  PROVIDER_QUOTA_EXCEEDED: false,
  RATE_LIMITED: true,
  PROVIDER_UNAVAILABLE: true,
  TIMEOUT: true,
  ABORTED: true,
  MODEL_REFUSED: false,
  OUTPUT_TRUNCATED: false,
  PROVIDER_REQUEST_REJECTED: false,
  INVALID_MODEL_OUTPUT: true,
};

/**
 * A review failure with a stable code. Messages are written for end users and
 * never include provider internals, API keys, or submitted code.
 */
export class ReviewError extends Error {
  readonly code: ReviewErrorCode;
  readonly retryable: boolean;

  constructor(code: ReviewErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ReviewError';
    this.code = code;
    this.retryable = RETRYABLE[code];
  }
}
