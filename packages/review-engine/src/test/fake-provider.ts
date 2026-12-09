import type { AiProvider, StructuredGenerationRequest } from '../ai/provider.js';

type Responder = (request: StructuredGenerationRequest, call: number) => Promise<unknown>;

/** In-memory provider for tests. Records every request; never touches the network. */
export function fakeProvider(respond: Responder) {
  const requests: StructuredGenerationRequest[] = [];
  const provider: AiProvider = {
    name: 'fake',
    model: 'fake-model',
    async generateStructured(request) {
      requests.push(request);
      const output = await respond(request, requests.length);
      return { output, model: 'fake-model' };
    },
  };
  return { provider, requests };
}

/** A provider call that only ends when its signal aborts. */
export function untilAborted(request: StructuredGenerationRequest): Promise<never> {
  return new Promise((_, reject) => {
    request.signal?.addEventListener('abort', () => {
      reject(new Error('aborted by signal'));
    });
  });
}

export function modelFinding(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Unknown discount codes no longer rejected',
    severity: 'medium',
    category: 'regression',
    summary: 'Invalid codes now silently apply no discount.',
    explanation: 'The throw for unknown codes was replaced with a fallback of 0.',
    whyIncorrect: 'Callers relied on the error to tell users their code was invalid.',
    trigger: 'Any call with a code that is not in DISCOUNTS.',
    impact: 'Users are not told their discount code is invalid.',
    location: { side: 'modified', startLine: 2, endLine: 2 },
    evidence: 'const discount = DISCOUNTS[code] ?? 0;',
    remediation: 'Keep throwing for unknown codes, or return an explicit validation result.',
    confidence: 'high',
    ...overrides,
  };
}
