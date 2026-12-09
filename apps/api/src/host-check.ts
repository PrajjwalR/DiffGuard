import type { FastifyInstance } from 'fastify';
import { ApiError } from './errors.js';

/** Host names that always reach the local API. */
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];

/** The host name of a `Host` header, without the port, lower-cased. */
export function hostnameOf(host: string | undefined): string {
  const value = (host ?? '').trim().toLowerCase();
  if (value.startsWith('[')) return value.slice(0, value.indexOf(']') + 1);
  const colon = value.lastIndexOf(':');
  return colon > 0 && value.indexOf(':') === colon ? value.slice(0, colon) : value;
}

/**
 * DNS-rebinding protection (ADR-056): a page on another domain can point that
 * domain at 127.0.0.1 and then talk to this API as if it were same-origin.
 * Requests must name a loopback host (or the configured `HOST`), so such
 * pages are refused before any route runs. The Vite proxy already sends
 * `Host: 127.0.0.1:<port>`.
 */
export function registerHostCheck(app: FastifyInstance, extraHosts: readonly string[] = []): void {
  const allowed = new Set([...LOOPBACK_HOSTS, ...extraHosts.map((host) => hostnameOf(host))]);
  app.addHook('onRequest', (request, _reply, done) => {
    // Platform health checks address the container directly; health has no side effects and
    // reveals only the provider and model names, so it answers for any host.
    const isHealthCheck = request.method === 'GET' && request.url === '/api/health';
    if (isHealthCheck || allowed.has(hostnameOf(request.headers.host))) {
      done();
      return;
    }
    done(
      new ApiError(
        403,
        'HOST_NOT_ALLOWED',
        'This API only answers requests addressed to this computer (localhost).',
      ),
    );
  });
}
