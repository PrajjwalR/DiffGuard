import { startFakeProviderServer } from '../apps/api/src/test/fake-provider-server.js';

/**
 * Local stand-in for the Gemini and Anthropic APIs, for the production
 * end-to-end tests (Bring Your Own Key). Accepts only the test key below.
 */
export const E2E_USER_KEY = 'test-key-e2e-user-not-real-0000';
const port = Number(process.env.FAKE_PROVIDER_PORT ?? '3193');

if (process.argv[1]?.endsWith('fake-provider.ts')) {
  const server = await startFakeProviderServer([E2E_USER_KEY], port);
  process.stdout.write(`fake provider on ${server.baseUrl}\n`);
}
