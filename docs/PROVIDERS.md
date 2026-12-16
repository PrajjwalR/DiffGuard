# AI providers

DiffGuard reviews code with a model from the provider you choose, using **your own API key**
(Bring Your Own Key, ADR-057). Ten providers are supported (ADR-063). Every AI feature (single-
and multi-file review, security focus, repository-mode review, and finding investigation) works
with each of them, because they all go through the same engine, prompts, and output validation.

## Supported providers

| Provider         | Get a key                                     | API used                             | Structured output                                           | Model discovery                                                                               |
| ---------------- | --------------------------------------------- | ------------------------------------ | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| OpenAI           | <https://platform.openai.com/api-keys>        | Chat Completions                     | Strict JSON schema                                          | `GET /v1/models`, filtered to structured-output chat models                                   |
| Anthropic Claude | <https://console.anthropic.com/settings/keys> | Messages (official SDK, streamed)    | Strict JSON schema                                          | `GET /v1/models`                                                                              |
| Google Gemini    | <https://aistudio.google.com/apikey>          | `generateContent`                    | Strict JSON schema                                          | `GET /v1beta/models`, `generateContent` models                                                |
| OpenRouter       | <https://openrouter.ai/settings/keys>         | Chat Completions                     | Strict JSON schema, routed only to upstreams that honour it | `GET /api/v1/models`, models listing `structured_outputs` (key proved with `GET /api/v1/key`) |
| DeepSeek         | <https://platform.deepseek.com/api_keys>      | Chat Completions                     | JSON mode; schema in instructions                           | `GET /models`                                                                                 |
| xAI Grok         | <https://console.x.ai>                        | Chat Completions                     | Strict JSON schema                                          | `GET /v1/models`, without image/video models                                                  |
| Mistral AI       | <https://console.mistral.ai/api-keys>         | Chat Completions                     | Strict JSON schema                                          | `GET /v1/models`, `completion_chat` and not retired                                           |
| Groq             | <https://console.groq.com/keys>               | Chat Completions (OpenAI-compatible) | JSON mode; schema in instructions                           | `GET /openai/v1/models`, active chat models                                                   |
| Together AI      | <https://api.together.ai/settings/api-keys>   | Chat Completions                     | JSON mode constrained by schema                             | `GET /v1/models`, `type: chat`                                                                |
| Fireworks AI     | <https://fireworks.ai/account/api-keys>       | Chat Completions                     | JSON mode constrained by schema                             | `GET /inference/v1/models`, chat models                                                       |

Checking a key only lists models, which is free with every provider. Reviews and
investigations are billed by your provider to your account.

### How models are offered

- After **Check key**, the dialog lists the models the key can use, already filtered to text
  chat models that can return JSON (no embeddings, speech, image, moderation, or
  Responses-API-only models). Lists are fetched live, so new models appear without a DiffGuard
  release, and retired ones disappear.
- Context window sizes are shown when the provider reports them (Gemini, OpenRouter, Mistral,
  Groq, Together AI).
- **Enter a model ID** accepts a model the provider does not list (a fine-tune, a newly released
  model). DiffGuard does not claim it works: the provider decides, and a rejected model is
  reported as "The AI provider rejected the request. Check the selected model".
- A model that is retired after you choose it fails the same way; check the key again to refresh
  the list.

### Provider-specific limitations

- **JSON mode providers (DeepSeek, Groq):** the provider guarantees JSON but not the review
  schema. DiffGuard adds the schema to the instructions and validates every answer with Zod, as
  it does for every provider; an unreadable answer is retried once, then reported.
- **Output caps:** DeepSeek chat models accept at most 8,192 output tokens, Groq and Together AI
  requests are capped at 8,192, and Fireworks AI at 16,384 (the server's
  `AI_REVIEW_MAX_OUTPUT_TOKENS` applies when lower). A very large review can be cut off; the app
  then reports `OUTPUT_TRUNCATED`.
- **Open-weight reasoning models** (DeepSeek R1-style models on Together, Groq, Fireworks) may
  wrap their answer in a `<think>` block or a code fence. Those wrappers are removed; nothing else
  in the answer is repaired.
- **OpenRouter:** only models that advertise structured outputs are listed, and requests ask
  OpenRouter to route only to upstream providers that support every parameter sent.
- **OpenAI:** Codex, `-pro`, search, deep-research, and computer-use models are Responses-API
  only and are not offered; `o1-mini`, `o1-preview`, and the first GPT-4o snapshot lack
  structured outputs.
- **Empty balance:** HTTP 402 (and OpenAI's `insufficient_quota`, Anthropic's "credit balance is
  too low") is reported as `PROVIDER_QUOTA_EXCEEDED`, so it is not confused with a wrong key.
- **Verification:** request and response shapes follow each provider's public API
  documentation and are covered by tests against mocked responses. No adapter was exercised
  against a live paid account during development (automated tests never call real AI services).

## Ollama (local models): investigated, not implemented

Ollama serves models on the user's own machine (`http://localhost:11434`) and exposes an
OpenAI-compatible endpoint, so an adapter would be small. It does not fit the current
architecture cleanly:

- AI calls are made **by the DiffGuard server**, not the browser. A hosted server (Vercel)
  cannot reach `localhost` on a user's machine.
- Letting users enter an arbitrary base URL would let anyone make the server send requests to
  internal addresses (server-side request forgery). DiffGuard does not accept user-supplied
  endpoints.
- Ollama needs no key, while the Bring Your Own Key request contract is built around one.

A self-hosted DiffGuard could support an operator-configured Ollama endpoint later (server-side
setting, never user input). That is a separate decision and is not built.

## Adding a provider

1. If it speaks OpenAI Chat Completions, verify its base URL, authentication, model list shape,
   and supported `response_format` in its documentation, then add an entry to
   `apps/api/src/providers/catalog.ts` (base URL, `*_BASE_URL` override, structured-output mode,
   token parameter, model filter, output cap). Otherwise write a dedicated adapter next to
   `gemini.ts` and `anthropic.ts`.
2. Add the ID to `USER_PROVIDERS` and `PROVIDER_LABEL` (`packages/shared/src/provider.ts`) and
   its display entry (`apps/web/src/byok/providers.ts`).
3. Add the `*_BASE_URL` variable to `apps/api/src/config.ts` and `apps/api/.env.example`.
4. Test the adapter with mocked responses (`openai-compatible.test.ts`, `models.test.ts`) and
   end to end through the fake provider server (`byok.test.ts`).
