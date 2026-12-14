import Anthropic from '@anthropic-ai/sdk';
import { ProviderError } from '@ai-code-reviewer/review-engine';
import type { AiProvider, StructuredGenerationRequest } from '@ai-code-reviewer/review-engine';

export type ReviewEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface AnthropicProviderOptions {
  client: Anthropic;
  model: string;
  effort: ReviewEffort;
  maxOutputTokens: number;
  /** Retry refused requests on a fallback model, for models that support it. */
  refusalFallback: boolean;
}

/** Models that accept Anthropic's `fallbacks: "default"` refusal routing. */
const REFUSAL_FALLBACK_MODELS = new Set([
  'claude-fable-5-1',
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-5-5',
]);
const REFUSAL_FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/**
 * Translates SDK errors into provider-neutral kinds. Most specific first:
 * in the TypeScript SDK the connection and abort errors subclass `APIError`.
 */
export function toProviderError(error: unknown): unknown {
  const status =
    error instanceof Anthropic.APIError && typeof error.status === 'number'
      ? error.status
      : undefined;
  const wrap = (kind: ProviderError['kind'], message: string) =>
    new ProviderError(kind, message, { cause: error, details: { status } });

  if (error instanceof Anthropic.APIUserAbortError) return wrap('aborted', 'Request aborted');
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new ProviderError('unavailable', 'The connection to the Anthropic API timed out', {
      cause: error,
      details: { networkTimeout: true },
    });
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return wrap('unavailable', 'Could not connect to the Anthropic API');
  }
  if (
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError
  ) {
    return wrap('auth', 'Anthropic API rejected the credentials');
  }
  if (error instanceof Anthropic.RateLimitError)
    return wrap('rate_limited', 'Anthropic API rate limit');
  // An empty prepaid balance is a 400 with a recognisable message, not a bad request.
  if (error instanceof Anthropic.BadRequestError && /credit balance/i.test(error.message)) {
    return wrap('quota', 'Anthropic account has no credit left');
  }
  if (
    error instanceof Anthropic.BadRequestError ||
    error instanceof Anthropic.NotFoundError ||
    error instanceof Anthropic.UnprocessableEntityError
  ) {
    return wrap('bad_request', 'Anthropic API rejected the request');
  }
  if (error instanceof Anthropic.APIError) {
    return wrap('unavailable', `Anthropic API error (status ${String(error.status)})`);
  }
  return error;
}

/**
 * `AiProvider` backed by the Anthropic Messages API, using structured outputs
 * (`output_config.format`) so the response is constrained to the review JSON
 * schema. Streams the response to avoid HTTP timeouts on long reviews.
 * Logs nothing: prompts contain user code.
 */
export function createAnthropicProvider(options: AnthropicProviderOptions): AiProvider {
  const { client, model, effort, maxOutputTokens } = options;
  const useFallback = options.refusalFallback && REFUSAL_FALLBACK_MODELS.has(model);

  async function generateStructured(request: StructuredGenerationRequest) {
    let message: Anthropic.Beta.BetaMessage;
    try {
      const stream = client.beta.messages.stream(
        {
          model,
          max_tokens: maxOutputTokens,
          system: request.system,
          messages: [{ role: 'user', content: request.userMessage }],
          output_config: {
            effort,
            format: { type: 'json_schema', schema: request.jsonSchema },
          },
          ...(useFallback ? { betas: [REFUSAL_FALLBACK_BETA], fallbacks: 'default' as const } : {}),
        },
        { signal: request.signal },
      );
      message = await stream.finalMessage();
    } catch (error) {
      throw toProviderError(error);
    }

    if (message.stop_reason === 'refusal') {
      throw new ProviderError('refused', 'The model declined the request');
    }
    if (
      message.stop_reason === 'max_tokens' ||
      message.stop_reason === 'model_context_window_exceeded'
    ) {
      throw new ProviderError('truncated', 'The response hit the token limit');
    }

    const text = message.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('');
    try {
      return { output: JSON.parse(text) as unknown, model: message.model };
    } catch (error) {
      throw new ProviderError('invalid_output', 'The response was not valid JSON', {
        cause: error,
      });
    }
  }

  return { name: 'anthropic', model, generateStructured };
}
