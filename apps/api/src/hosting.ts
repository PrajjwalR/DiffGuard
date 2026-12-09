import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

/**
 * Public hosting (ADR-058): the API serves the built web app from the same
 * origin (no CORS), and every response carries security headers. The Content
 * Security Policy allows only this origin, GitHub's API (pull requests are
 * read in the browser), and the one inline script of `index.html` by hash.
 */

/** SHA-256 hashes of the inline `<script>` blocks of the built page, for the CSP. */
export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  for (const match of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    const body = match[1] ?? '';
    if (body.trim() === '') continue;
    hashes.push(`'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`);
  }
  return hashes;
}

export function contentSecurityPolicy(scriptHashes: readonly string[]): string {
  return [
    "default-src 'self'",
    `script-src 'self' ${scriptHashes.join(' ')}`.trim(),
    // CSS files only; `style` attributes (sizes, positions) are allowed, `<style>` blocks are not.
    "style-src 'self'",
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self' https://api.github.com",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Headers for every response; `Strict-Transport-Security` only over HTTPS. */
export function registerSecurityHeaders(app: FastifyInstance, csp: string | null): void {
  app.addHook('onSend', (request, reply, payload, done) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    reply.header(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()',
    );
    if (csp) reply.header('Content-Security-Policy', csp);
    if (request.protocol === 'https') {
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    // API responses contain submitted code, results, and errors: never cache them anywhere.
    if (request.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    done(null, payload);
  });
}

/** Serves the built web app. Hashed assets are cached for a year; the page itself is revalidated. */
export function registerWebApp(app: FastifyInstance, distDir: string): void {
  void app.register(fastifyStatic, {
    root: distDir,
    index: ['index.html'],
    wildcard: true,
    // Dotfiles and directory listings are never served.
    dotfiles: 'deny',
    list: false,
    setHeaders: (res, path) => {
      res.header(
        'Cache-Control',
        /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache',
      );
    },
  });
}

/** Reads the built page and returns its CSP. Throws if the build is missing. */
export function cspForBuild(distDir: string): string {
  const html = readFileSync(join(distDir, 'index.html'), 'utf8');
  return contentSecurityPolicy(inlineScriptHashes(html));
}
