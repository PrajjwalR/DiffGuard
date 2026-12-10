import { createRemoteJWKSet, decodeJwt, jwtVerify } from 'jose';
import type { JWTPayload, JWTVerifyGetKey } from 'jose';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError } from './errors.js';

/**
 * Firebase Authentication for the API (ADR-060). The browser signs in with
 * the Firebase client SDK and sends its ID token as `Authorization: Bearer`.
 * The API verifies the token itself (RS256 signature against Google's public
 * keys, issuer, audience, expiry, subject) and needs no service-account
 * credentials: only the project ID, which is public.
 */

/** The verified caller. The ID comes from the token's signed `sub` claim, never from the client. */
export interface AuthUser {
  uid: string;
  emailVerified: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the auth hook on protected routes once the token is verified. */
    user: AuthUser | null;
  }
}

export interface TokenVerifier {
  verify(token: string): Promise<AuthUser>;
}

/** Google's public keys for Firebase ID tokens, as a JWK set (cached and rotated by `jose`). */
export const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

/** Firebase UIDs are at most 128 characters. */
const MAX_UID_LENGTH = 128;
/** Tolerated clock difference between Google and this server. */
const CLOCK_TOLERANCE_S = 30;

export class InvalidTokenError extends Error {}

function userFrom(payload: JWTPayload, nowSeconds: number): AuthUser {
  const uid = payload.sub;
  if (typeof uid !== 'string' || uid === '' || uid.length > MAX_UID_LENGTH) {
    throw new InvalidTokenError('Token has no valid subject');
  }
  const authTime = payload['auth_time'];
  if (typeof authTime !== 'number' || authTime > nowSeconds + CLOCK_TOLERANCE_S) {
    throw new InvalidTokenError('Token has no valid auth_time');
  }
  return { uid, emailVerified: payload['email_verified'] === true };
}

export function createFirebaseTokenVerifier(options: {
  projectId: string;
  /** Tests pass a local key set; production fetches Google's keys. */
  keys?: JWTVerifyGetKey;
  now?: () => number;
}): TokenVerifier {
  const keys = options.keys ?? createRemoteJWKSet(new URL(FIREBASE_JWKS_URL));
  const now = options.now ?? Date.now;
  return {
    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, keys, {
          algorithms: ['RS256'],
          issuer: `https://securetoken.google.com/${options.projectId}`,
          audience: options.projectId,
          requiredClaims: ['exp', 'iat', 'sub', 'auth_time'],
          clockTolerance: CLOCK_TOLERANCE_S,
          currentDate: new Date(now()),
        });
        return userFrom(payload, Math.floor(now() / 1000));
      } catch (error) {
        throw error instanceof InvalidTokenError
          ? error
          : new InvalidTokenError('Token verification failed', { cause: error });
      }
    },
  };
}

/**
 * The Firebase Auth Emulator issues unsigned tokens. This verifier accepts
 * them and checks everything except the signature; configuration allows it
 * only for local development and tests, never on Vercel (see config.ts).
 */
export function createEmulatorTokenVerifier(options: {
  projectId: string;
  now?: () => number;
}): TokenVerifier {
  const now = options.now ?? Date.now;
  return {
    verify(token) {
      try {
        const header = JSON.parse(
          Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8'),
        ) as { alg?: unknown };
        if (header.alg !== 'none') throw new InvalidTokenError('Not an emulator token');
        const payload = decodeJwt(token);
        const seconds = Math.floor(now() / 1000);
        if (payload.iss !== `https://securetoken.google.com/${options.projectId}`) {
          throw new InvalidTokenError('Wrong issuer');
        }
        if (payload.aud !== options.projectId) throw new InvalidTokenError('Wrong audience');
        if (typeof payload.exp !== 'number' || payload.exp < seconds - CLOCK_TOLERANCE_S) {
          throw new InvalidTokenError('Token expired');
        }
        return Promise.resolve(userFrom(payload, seconds));
      } catch (error) {
        return Promise.reject(
          error instanceof InvalidTokenError
            ? error
            : new InvalidTokenError('Token verification failed', { cause: error }),
        );
      }
    },
  };
}

/** Routes anyone may call: the health check (platform probes, the status badge). */
const PUBLIC_ROUTES = new Set(['GET /api/health', 'HEAD /api/health']);

const isProtected = (request: FastifyRequest) => {
  const path = request.url.split('?')[0] ?? '';
  return path.startsWith('/api/') && !PUBLIC_ROUTES.has(`${request.method} ${path}`);
};

/** `Bearer <token>`, or `null`. Tokens are a few kB; anything far larger is not one. */
export function bearerToken(header: string | undefined): string | null {
  const match = /^Bearer ([A-Za-z0-9._-]{1,8192})$/.exec(header?.trim() ?? '');
  return match?.[1] ?? null;
}

/**
 * Requires a valid Firebase ID token on every `/api/*` route except health.
 * Missing or invalid tokens get `401`; an unverified email gets `403`.
 * Static files and unknown non-API paths are not affected.
 */
export function registerAuth(app: FastifyInstance, verifier: TokenVerifier): void {
  app.addHook('onRequest', async (request) => {
    if (!isProtected(request)) return;
    const token = bearerToken(request.headers.authorization);
    if (!token) {
      throw new ApiError(401, 'AUTH_REQUIRED', 'Sign in to use DiffGuard.', { retryable: false });
    }
    let user: AuthUser;
    try {
      user = await verifier.verify(token);
    } catch (error) {
      // The reason stays in the server logs at debug level; the token itself is never logged.
      request.log.debug(
        { reason: error instanceof Error ? error.message : 'unknown' },
        'Bad token',
      );
      throw new ApiError(
        401,
        'INVALID_TOKEN',
        'Your session has expired or is not valid. Sign in again.',
        { retryable: false },
      );
    }
    if (!user.emailVerified) {
      throw new ApiError(
        403,
        'EMAIL_NOT_VERIFIED',
        'Verify your email address before using DiffGuard.',
        { retryable: false },
      );
    }
    request.user = user;
  });
}
