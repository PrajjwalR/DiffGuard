/**
 * The engine's only view of an AI model. Provider SDKs live in adapters that
 * implement this interface (see `apps/api/src/providers/`); review logic never
 * imports a vendor SDK.
 */
export interface StructuredGenerationRequest {
  /** Stable instructions (role, rules, output contract). */
  system: string;
  /** The per-request content to analyze. */
  userMessage: string;
  /**
   * JSON Schema the response must follow. Adapters should use the provider's
   * native structured-output support where available. Regardless, the caller
   * re-validates the result: provider output is always untrusted.
   */
  jsonSchema: Record<string, unknown>;
  signal?: AbortSignal | undefined;
}

export interface StructuredGenerationResult {
  /** Parsed JSON as returned by the model. Untrusted: validate before use. */
  output: unknown;
  /** The model that actually produced the output (may differ from the configured one after a fallback). */
  model: string;
}

export interface AiProvider {
  /** Short identifier, e.g. `anthropic`. Shown in review metadata. */
  readonly name: string;
  /** Configured model identifier. */
  readonly model: string;
  generateStructured(request: StructuredGenerationRequest): Promise<StructuredGenerationResult>;
}

export type ProviderErrorKind =
  /** Credentials missing, invalid, or not permitted. */
  | 'auth'
  /** The account behind the key has no credit or quota left (HTTP 402). */
  | 'quota'
  /** Provider rate limit hit. */
  | 'rate_limited'
  /** Overloaded, 5xx, or network failure. */
  | 'unavailable'
  /** The request was cancelled through its AbortSignal. */
  | 'aborted'
  /** The model declined to answer. */
  | 'refused'
  /** Output hit the token limit before completing. */
  | 'truncated'
  /** The provider rejected the request as invalid (e.g. unsupported model or parameter). */
  | 'bad_request'
  /** The response could not be read as JSON. */
  | 'invalid_output';

/** What the adapter knows about a failure, for the engine's retry policy (ADR-019). */
export interface ProviderErrorDetails {
  /** HTTP status the provider answered with, when it answered. */
  status?: number | undefined;
  /** The connection timed out (connect, headers, or body) before an answer. */
  networkTimeout?: boolean | undefined;
}

/** Errors adapters throw, so the engine never needs to know a vendor's error types. */
export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly details: ProviderErrorDetails;

  constructor(
    kind: ProviderErrorKind,
    message: string,
    options?: { cause?: unknown; details?: ProviderErrorDetails },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ProviderError';
    this.kind = kind;
    this.details = options?.details ?? {};
  }
}
