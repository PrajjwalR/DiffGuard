import { ProviderError } from '@ai-code-reviewer/review-engine';
import type { AiProvider, StructuredGenerationRequest } from '@ai-code-reviewer/review-engine';
import { parseBody, sendRequest } from './http.js';

/**
 * How a provider constrains the answer to JSON (ADR-063). Providers that speak
 * the OpenAI Chat Completions protocol differ here, so each one says what it
 * supports instead of being forced into one shape:
 *  - `json_schema`: OpenAI-style strict structured output (`response_format.json_schema`);
 *  - `json_object_with_schema`: JSON mode constrained by a schema (`response_format.schema`,
 *    Together AI and Fireworks AI);
 *  - `json_object`: JSON mode only (DeepSeek, Groq); the schema goes in the instructions.
 * Whatever the mode, the engine validates the result with Zod: output is untrusted.
 */
export type StructuredOutputMode = 'json_schema' | 'json_object_with_schema' | 'json_object';

export interface OpenAiCompatibleProviderOptions {
  /** Provider ID shown in review metadata, e.g. `openai`. */
  name: string;
  /** For error messages, e.g. `OpenAI`. Never contains the key. */
  label: string;
  /** API root that `/chat/completions` hangs off, without a trailing slash. */
  baseUrl: string;
  apiKey: string;
  model: string;
  maxOutputTokens: number;
  structuredOutput: StructuredOutputMode;
  /** OpenAI's reasoning models accept only `max_completion_tokens`. */
  tokenParameter: 'max_tokens' | 'max_completion_tokens';
  /** Provider-specific fields merged into the request body. */
  extraBody?: Readonly<Record<string, unknown>> | undefined;
  /** Injected in tests; defaults to the global `fetch`. */
  fetch?: typeof fetch | undefined;
}

/** The parts of a Chat Completions response this adapter reads. */
interface ChatCompletion {
  model?: string;
  choices?: {
    finish_reason?: string | null;
    message?: {
      content?: string | { type?: string; text?: string }[] | null;
      refusal?: string | null;
    };
  }[];
  /** OpenRouter can answer 200 with an error from the upstream provider. */
  error?: { code?: number | string; message?: string };
}

/**
 * Maps an HTTP error to a provider-neutral kind. Reads the body only for
 * well-known machine codes; the body's text is never passed on (it can echo
 * request content).
 */
export function chatErrorFromStatus(status: number, body: string, label: string): ProviderError {
  const details = { details: { status } };
  if (status === 401 || status === 403) {
    return new ProviderError('auth', `${label} API rejected the credentials`, details);
  }
  // OpenAI reports an exhausted balance as 429 `insufficient_quota`; others use 402.
  if (status === 402 || (status === 429 && /insufficient_quota/.test(body))) {
    return new ProviderError('quota', `${label} account has no credit left`, details);
  }
  if (status === 429) return new ProviderError('rate_limited', `${label} API rate limit`, details);
  if (status === 400 || status === 404 || status === 413 || status === 422) {
    return new ProviderError('bad_request', `${label} API rejected the request`, details);
  }
  return new ProviderError('unavailable', `${label} API error (status ${String(status)})`, details);
}

/** Instructions that carry the schema when the provider cannot enforce it natively. */
export function schemaInstructions(jsonSchema: Record<string, unknown>): string {
  return [
    '<output_format>',
    'Respond with one JSON object only: no prose before or after it and no Markdown code fences.',
    'The object must match this JSON Schema exactly (every property is required; use null where the schema allows it):',
    JSON.stringify(jsonSchema),
    '</output_format>',
  ].join('\n');
}

function responseFormat(mode: StructuredOutputMode, jsonSchema: Record<string, unknown>) {
  switch (mode) {
    case 'json_schema':
      return {
        type: 'json_schema',
        json_schema: { name: 'diffguard_output', strict: true, schema: jsonSchema },
      };
    case 'json_object_with_schema':
      return { type: 'json_object', schema: jsonSchema };
    case 'json_object':
      return { type: 'json_object' };
  }
}

/**
 * Reads the model's JSON. Open-weight reasoning models served in JSON mode can
 * still wrap the object in a `<think>` block or a code fence; those wrappers are
 * removed, nothing else is repaired. The engine validates whatever comes back.
 */
export function parseModelJson(text: string): unknown {
  const trimmed = text
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .trim()
    .replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, '$1');
  try {
    return JSON.parse(trimmed) as unknown;
  } catch (error) {
    throw new ProviderError('invalid_output', 'The response was not valid JSON', { cause: error });
  }
}

/**
 * `AiProvider` for providers that implement the OpenAI Chat Completions API
 * (OpenAI, OpenRouter, DeepSeek, xAI, Mistral, Groq, Together AI, Fireworks
 * AI). Plain `fetch`, one call per request (the engine decides about retries,
 * ADR-019), the key in the `Authorization` header only. Logs nothing: prompts
 * contain user code.
 */
export function createOpenAiCompatibleProvider(
  options: OpenAiCompatibleProviderOptions,
): AiProvider {
  const { name, label, apiKey, model, structuredOutput } = options;
  const fetchImpl = options.fetch ?? fetch;
  const url = `${options.baseUrl}/chat/completions`;

  async function generateStructured(request: StructuredGenerationRequest) {
    const system =
      structuredOutput === 'json_schema'
        ? request.system
        : `${request.system}\n\n${schemaInstructions(request.jsonSchema)}`;
    const { ok, status, body } = await sendRequest(
      fetchImpl,
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          ...options.extraBody,
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: request.userMessage },
          ],
          [options.tokenParameter]: options.maxOutputTokens,
          response_format: responseFormat(structuredOutput, request.jsonSchema),
          stream: false,
        }),
        ...(request.signal ? { signal: request.signal } : {}),
      },
      label,
    );
    if (!ok) throw chatErrorFromStatus(status, body, label);

    const data = parseBody<ChatCompletion>(body, label);
    if (data.error) {
      const code = typeof data.error.code === 'number' ? data.error.code : 502;
      throw chatErrorFromStatus(
        code,
        typeof data.error.code === 'string' ? data.error.code : '',
        label,
      );
    }
    const choice = data.choices?.[0];
    if (!choice) {
      throw new ProviderError('invalid_output', `${label} API returned no answer`);
    }
    if (choice.message?.refusal || choice.finish_reason === 'content_filter') {
      throw new ProviderError('refused', 'The model declined the request');
    }
    if (choice.finish_reason === 'length') {
      throw new ProviderError('truncated', 'The response hit the token limit');
    }
    const content = choice.message?.content;
    const text =
      typeof content === 'string'
        ? content
        : (content ?? [])
            .flatMap((part) => (typeof part.text === 'string' ? [part.text] : []))
            .join('');
    return { output: parseModelJson(text), model: data.model || model };
  }

  return { name, model, generateStructured };
}
