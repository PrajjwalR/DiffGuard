import type { HealthResponse } from '@ai-code-reviewer/shared';
import type { FastifyInstance } from 'fastify';

/** What the server reports about its AI configuration: names only, never credentials. */
export type AiStatus = NonNullable<HealthResponse['ai']>;

export function registerHealthRoutes(app: FastifyInstance, ai?: AiStatus): void {
  app.get('/api/health', (): HealthResponse => ({
    status: 'ok',
    service: 'api',
    uptimeSeconds: process.uptime(),
    timestamp: new Date().toISOString(),
    ...(ai ? { ai } : {}),
  }));
}
