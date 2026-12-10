import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { JWTPayload } from 'jose';
import { createFirebaseTokenVerifier } from '../auth.js';

export const TEST_PROJECT_ID = 'demo-diffguard';

/**
 * Signs Firebase-shaped ID tokens with a local key, and a verifier that trusts
 * only that key: the real verification code runs, with no network and no
 * Google keys. `sign` overrides any claim to test rejections.
 */
export async function createTestTokens() {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const { privateKey: otherKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const keys = createLocalJWKSet({ keys: [jwk] });

  const sign = async (
    claims: JWTPayload & { email_verified?: boolean; auth_time?: number } = {},
    options: { key?: 'right' | 'wrong'; expiresInS?: number; issuedAtS?: number } = {},
  ) => {
    const now = Math.floor(Date.now() / 1000);
    const iat = options.issuedAtS ?? now - 10;
    return new SignJWT({ email_verified: true, auth_time: iat, ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(claims.iss ?? `https://securetoken.google.com/${TEST_PROJECT_ID}`)
      .setAudience(claims.aud ?? TEST_PROJECT_ID)
      .setSubject(typeof claims.sub === 'string' ? claims.sub : 'user-a')
      .setIssuedAt(iat)
      .setExpirationTime(iat + (options.expiresInS ?? 3600))
      .sign(options.key === 'wrong' ? otherKey : privateKey);
  };

  return { sign, verifier: createFirebaseTokenVerifier({ projectId: TEST_PROJECT_ID, keys }) };
}
