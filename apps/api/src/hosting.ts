import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import { WEB_APP_PATHS } from '@ai-code-reviewer/shared';
import type { FastifyInstance } from 'fastify';

/**
 * Public hosting (ADR-058): the API serves the built web app from the same
 * origin (no CORS), and every response carries security headers. The Content
 * Security Policy allows only this origin, GitHub's API (pull requests are
 * read in the browser), the one inline script of `index.html` by hash, and,
 * with accounts (ADR-060), what Firebase Authentication needs in the browser.
 * The same policy is written into the Vercel configuration (ADR-062).
 */

export interface CspOptions {
  /** The Firebase auth domain (`<project>.firebaseapp.com`); adds Firebase sign-in sources. */
  firebaseAuthDomain?: string | undefined;
  /** `host:port` of the Firebase Auth Emulator (local tests only): the browser talks to it. */
  firebaseEmulatorHost?: string | undefined;
}

/** A bare host name, so a configured value can never inject other CSP directives. */
function hostSource(value: string): string {
  const host = value.trim().toLowerCase();
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(host)) {
    throw new Error(`Invalid Firebase auth domain for the CSP: ${JSON.stringify(value)}`);
  }
  return `https://${host}`;
}

/** The emulator is plain HTTP on this machine; anything else is refused. */
function emulatorSource(value: string): string {
  const host = value.trim().toLowerCase();
  if (!/^(127\.0\.0\.1|localhost):\d{1,5}$/.test(host)) {
    throw new Error(
      `The Firebase Auth Emulator must run on this machine: ${JSON.stringify(value)}`,
    );
  }
  return `http://${host}`;
}

/**
 * Sources Firebase Authentication uses from the browser: the Identity Toolkit
 * and Secure Token APIs (sign-in, token refresh), Google's script loader for
 * the sign-in pop-up, and the auth domain's helper frame.
 */
export function firebaseCspSources(authDomain: string) {
  return {
    script: ['https://apis.google.com'],
    connect: ['https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com'],
    frame: [hostSource(authDomain)],
  };
}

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

export function contentSecurityPolicy(
  scriptHashes: readonly string[],
  options: CspOptions = {},
): string {
  const firebase = options.firebaseAuthDomain
    ? firebaseCspSources(options.firebaseAuthDomain)
    : { script: [], connect: [], frame: [] };
  const list = (...items: string[]) => items.filter(Boolean).join(' ');
  return [
    "default-src 'self'",
    list("script-src 'self'", ...scriptHashes, ...firebase.script),
    // CSS files only; `style` attributes (sizes, positions) are allowed, `<style>` blocks are not.
    "style-src 'self'",
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    list(
      "connect-src 'self' https://api.github.com",
      ...firebase.connect,
      ...(options.firebaseEmulatorHost ? [emulatorSource(options.firebaseEmulatorHost)] : []),
    ),
    ...(firebase.frame.length > 0 ? [list("frame-src 'self'", ...firebase.frame)] : []),
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/**
 * Headers for every response; `Strict-Transport-Security` only over HTTPS.
 * `Cross-Origin-Opener-Policy` allows pop-ups: Google sign-in talks to its
 * pop-up window (ADR-060); pages that open this one still lose their handle.
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy':
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()',
};
export function registerSecurityHeaders(app: FastifyInstance, csp: string | null): void {
  app.addHook('onSend', (request, reply, payload, done) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) reply.header(name, value);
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
  // Client-side pages (ADR-059): a reload or a shared link gets the app, which shows the page.
  for (const path of WEB_APP_PATHS) {
    app.get(path, (_request, reply) => {
      reply.header('Cache-Control', 'no-cache');
      return reply.sendFile('index.html');
    });
  }
}

/** Reads the built page and returns its CSP. Throws if the build is missing. */
export function cspForBuild(distDir: string, options: CspOptions = {}): string {
  const html = readFileSync(join(distDir, 'index.html'), 'utf8');
  return contentSecurityPolicy(inlineScriptHashes(html), options);
}
