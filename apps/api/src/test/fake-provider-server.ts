import { createServer } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A local stand-in for the Gemini, Anthropic, and OpenAI-compatible HTTP APIs, so Bring Your Own
 * Key can be tested end to end without real keys or network access. It
 * records every request it receives (URL and headers) and accepts only the
 * keys it was told are valid.
 */
export interface FakeProviderRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
}

export interface FakeProviderServer {
  baseUrl: string;
  requests: FakeProviderRequest[];
  close: () => Promise<void>;
}

const REVIEW = {
  overallAssessment: 'Removes the initial value of reduce.',
  majorRisk: null,
  findings: [],
};

export async function startFakeProviderServer(
  validKeys: readonly string[],
  port = 0,
): Promise<FakeProviderServer> {
  const requests: FakeProviderRequest[] = [];
  const server = createServer((req, res) => {
    // End-to-end tests read what the fake received (they run in another process).
    if (req.url === '/__requests') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(requests));
      return;
    }
    requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers });
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    req.resume();
    req.on('end', () => {
      const url = req.url ?? '';
      // Gemini: key in x-goog-api-key; an invalid key is a 400 mentioning API_KEY_INVALID.
      if (url.startsWith('/gemini/')) {
        const key = req.headers['x-goog-api-key'];
        if (typeof key !== 'string' || !validKeys.includes(key)) {
          send(400, {
            error: {
              code: 400,
              message: 'API key not valid.',
              status: 'INVALID_ARGUMENT',
              details: [{ reason: 'API_KEY_INVALID' }],
            },
          });
          return;
        }
        if (url.startsWith('/gemini/models?')) {
          send(200, {
            models: [
              {
                name: 'models/gemini-3.5-flash-lite',
                displayName: 'Gemini 3.5 Flash-Lite',
                supportedGenerationMethods: ['generateContent'],
              },
              {
                name: 'models/gemini-embedding-2',
                displayName: 'Embedding',
                supportedGenerationMethods: ['embedContent'],
              },
              {
                name: 'models/imagen-4',
                displayName: 'Imagen',
                supportedGenerationMethods: ['generateContent'],
              },
            ],
          });
          return;
        }
        send(200, {
          candidates: [
            { finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(REVIEW) }] } },
          ],
          modelVersion: url.split('/models/')[1]?.split(':')[0] ?? 'unknown',
        });
        return;
      }
      // Anthropic: the SDK sends an explicit key as `Authorization: Bearer <key>` (or `x-api-key`).
      if (url.startsWith('/anthropic/v1/models')) {
        const bearer = req.headers.authorization?.replace(/^Bearer /, '');
        const key = bearer ?? req.headers['x-api-key'];
        if (typeof key !== 'string' || !validKeys.includes(key)) {
          send(401, {
            type: 'error',
            error: { type: 'authentication_error', message: 'invalid x-api-key' },
          });
          return;
        }
        send(200, {
          data: [
            {
              type: 'model',
              id: 'claude-sonnet-5-5',
              display_name: 'Claude Sonnet 5.5',
              created_at: '2026-01-01T00:00:00Z',
            },
          ],
          has_more: false,
          first_id: 'claude-sonnet-5-5',
          last_id: 'claude-sonnet-5-5',
        });
        return;
      }
      // OpenAI-compatible providers (ADR-063): `/<provider>/...` with `Authorization: Bearer <key>`.
      const compatible =
        /^\/(openai|openrouter|deepseek|xai|mistral|groq|together|fireworks)(\/.*)$/.exec(url);
      if (compatible) {
        const [, provider, path] = compatible;
        const key = req.headers.authorization?.replace(/^Bearer /, '');
        if (typeof key !== 'string' || !validKeys.includes(key)) {
          send(401, { error: { message: 'Incorrect API key provided.', code: 'invalid_api_key' } });
          return;
        }
        if (path === '/key') {
          send(200, { data: { label: 'fake', limit: null, usage: 0 } });
          return;
        }
        if (path === '/models') {
          const models = [
            {
              id: provider === 'openai' ? 'gpt-5-mini' : `${provider ?? ''}-chat-1`,
              object: 'model',
              created: 1_800_000_000,
              type: 'chat',
              supported_parameters: ['structured_outputs'],
            },
            { id: 'text-embedding-4', object: 'model', created: 1_700_000_000, type: 'embedding' },
          ];
          send(200, provider === 'together' ? models : { object: 'list', data: models });
          return;
        }
        if (path === '/chat/completions' && req.method === 'POST') {
          send(200, {
            model: 'served-model',
            choices: [
              {
                finish_reason: 'stop',
                message: { role: 'assistant', content: JSON.stringify(REVIEW) },
              },
            ],
          });
          return;
        }
      }
      send(404, { error: { message: 'not found' } });
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(port, '127.0.0.1', resolve);
  });
  const { port: bound } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${bound}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}
