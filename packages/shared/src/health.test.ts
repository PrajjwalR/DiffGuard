import { describe, expect, it } from 'vitest';
import { healthResponseSchema } from './health.js';

describe('healthResponseSchema', () => {
  const valid = {
    status: 'ok',
    service: 'api',
    uptimeSeconds: 12.5,
    timestamp: '2026-01-01T00:00:00.000Z',
  };

  it('accepts a well-formed health response', () => {
    expect(healthResponseSchema.parse(valid)).toEqual(valid);
  });

  it('rejects a status other than "ok"', () => {
    expect(healthResponseSchema.safeParse({ ...valid, status: 'degraded' }).success).toBe(false);
  });

  it('rejects a non-ISO timestamp', () => {
    expect(healthResponseSchema.safeParse({ ...valid, timestamp: 'yesterday' }).success).toBe(
      false,
    );
  });

  it('rejects negative uptime', () => {
    expect(healthResponseSchema.safeParse({ ...valid, uptimeSeconds: -1 }).success).toBe(false);
  });
});
