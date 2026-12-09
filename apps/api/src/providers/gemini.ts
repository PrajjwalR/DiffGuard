import { ProviderError } from '@ai-code-reviewer/review-engine';
import type { AiProvider, StructuredGenerationRequest } from '@ai-code-reviewer/review-engine';

export interface GeminiProviderOptions {
  apiKey: string;
  model: string;
  maxOutputTokens: number;
  /** Injected in tests; defaults to the global `fetch`. */
  fetch?: typeof fetch;
  baseUrl?: string;
}

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
/** undici error codes for a connection that timed out before an answer. */
const TIMEOUT_CODES = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ETIMEDOUT',
]);

function isNetworkTimeout(error: unknown): boolean {
  for (let current = error, depth = 0; current && depth < 4; depth++) {
    if (current instanceof Error && current.name === 'TimeoutError') return true;
    const code =
      typeof current === 'object' && 'code' in current && typeof current.code === 'string'
        ? current.code
        : undefined;
    if (code && TIMEOUT_CODES.has(code)) return true;
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}

/** The parts of a `generateContent` response this adapter reads. */
interface GenerateContentResponse {
  candidates?: {
    finishReason?: string;
    content?: { parts?: { text?: string; thought?: boolean }[] };
  }[];
  promptFeedback?: { blockReason?: string };
  modelVersion?: string;
}

/** Finish reasons meaning the model or its safety filters declined to answer. */
const REFUSAL_FINISH_REASONS = new Set([
  'SAFETY',
  'RECITATION',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
]);

export function errorFromStatus(status: number, body: string): ProviderError {
  const details = { details: { status } };
  // An invalid key is reported as 400 INVALID_ARGUMENT, not 401.
  if (status === 401 || status === 403 || (status === 400 && /API[_ ]KEY/i.test(body))) {
    return new ProviderError('auth', 'Gemini API rejected the credentials', details);
  }
  if (status === 429) return new ProviderError('rate_limited', 'Gemini API rate limit', details);
  if (status === 400 || status === 404) {
    return new ProviderError('bad_request', 'Gemini API rejected the request', details);
  }
  return new ProviderError('unavailable', `Gemini API error (status ${String(status)})`, details);
}

/**
 * `AiProvider` backed by the Gemini `generateContent` REST endpoint, using
 * JSON-schema structured output (`responseJsonSchema`). Plain `fetch` keeps it
 * dependency-free. The key travels in a header, never in the URL.
 * Logs nothing: prompts contain user code.
 */
export function createGeminiProvider(options: GeminiProviderOptions): AiProvider {
  const { apiKey, model, maxOutputTokens } = options;
  const fetchImpl = options.fetch ?? fetch;
  const url = `${options.baseUrl ?? DEFAULT_BASE_URL}/models/${encodeURIComponent(model)}:generateContent`;

  /**
   * Sends the request once; the engine decides about retries (ADR-019).
   * Network failures become `ProviderError`s; HTTP errors are returned.
   */
  async function send(request: StructuredGenerationRequest) {
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: request.system }] },
          contents: [{ role: 'user', parts: [{ text: request.userMessage }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseJsonSchema: request.jsonSchema,
            maxOutputTokens,
          },
        }),
        ...(request.signal ? { signal: request.signal } : {}),
      });
      return { response, body: await response.text() };
    } catch (error) {
      if (request.signal?.aborted) {
        throw new ProviderError('aborted', 'Request aborted', { cause: error });
      }
      throw new ProviderError('unavailable', 'Could not connect to the Gemini API', {
        cause: error,
        details: { networkTimeout: isNetworkTimeout(error) },
      });
    }
  }

  async function generateStructured(request: StructuredGenerationRequest) {
    const { response, body } = await send(request);

    if (!response.ok) throw errorFromStatus(response.status, body);

    let data: GenerateContentResponse;
    try {
      data = JSON.parse(body) as GenerateContentResponse;
    } catch (error) {
      throw new ProviderError('unavailable', 'Gemini API returned an unreadable response', {
        cause: error,
      });
    }

    if (data.promptFeedback?.blockReason) {
      throw new ProviderError('refused', 'The request was blocked by the provider');
    }
    const candidate = data.candidates?.[0];
    const finishReason = candidate?.finishReason ?? '';
    if (REFUSAL_FINISH_REASONS.has(finishReason)) {
      throw new ProviderError('refused', 'The model declined the request');
    }
    if (finishReason === 'MAX_TOKENS') {
      throw new ProviderError('truncated', 'The response hit the token limit');
    }

    const text = (candidate?.content?.parts ?? [])
      .flatMap((part) =>
        part.thought !== true && typeof part.text === 'string' ? [part.text] : [],
      )
      .join('');
    try {
      return { output: JSON.parse(text) as unknown, model: data.modelVersion ?? model };
    } catch (error) {
      throw new ProviderError('invalid_output', 'The response was not valid JSON', {
        cause: error,
      });
    }
  }

  return { name: 'gemini', model, generateStructured };
}
