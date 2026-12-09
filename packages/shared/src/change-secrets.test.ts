import { describe, expect, it } from 'vitest';
import { investigateRequestSchema } from './investigation.js';
import { reviewRequestSchema } from './review.js';
import { describeChangeSecretFinding, detectChangeSecrets } from './secrets.js';

/** Stage 8.10 (ADR-054): changed code follows the related-file secret rules. */

// Built at runtime so no credential-shaped literal lives in the repository.
const join = (...parts: string[]) => parts.join('');
const TOKEN = join('gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8');
const POSSIBLE = 'const password = "hunter2hunter2";\n';
const messages = (body: unknown) =>
  reviewRequestSchema.safeParse(body).error?.issues.map((issue) => issue.message) ?? [];

describe('detectChangeSecrets', () => {
  it('reports each rule once, preferring version B, and never the matched text', () => {
    const findings = detectChangeSecrets(`a\nkey = "${TOKEN}"\n`, `key = "${TOKEN}"\n`);
    expect(findings).toEqual([
      {
        rule: 'github-token',
        label: 'a GitHub token',
        confidence: 'high',
        line: 1,
        side: 'modified',
      },
    ]);
    expect(detectChangeSecrets(`x\nkey = "${TOKEN}"\n`, 'key = process.env.TOKEN\n')).toMatchObject(
      [{ side: 'original', line: 2 }],
    );
    const text = describeChangeSecretFinding(findings[0]!, 'src/a.ts');
    expect(text).toBe(
      'Blocked: src/a.ts, version B, line 1 contains a GitHub token. Code with credentials is never sent to the AI provider; replace the credential (for example with a placeholder) and review again.',
    );
    expect(text).not.toContain(TOKEN);
  });
});

describe('reviewRequestSchema secret rules for changed code', () => {
  const base = { original: 'a\n', modified: 'b\n', fileName: 'src/a.ts' };

  it('blocks a recognizable credential in either version, with no override', () => {
    for (const body of [
      { ...base, modified: `const t = "${TOKEN}";\n` },
      { ...base, original: `const t = "${TOKEN}";\n` },
      { ...base, modified: `const t = "${TOKEN}";\n`, acknowledgeSecretWarning: true },
    ]) {
      const found = messages(body);
      expect(found.some((m) => m.startsWith('Blocked: src/a.ts'))).toBe(true);
      expect(found.join(' ')).not.toContain(TOKEN);
    }
  });

  it('accepts a change that removes a leaked credential once it is replaced', () => {
    expect(
      reviewRequestSchema.safeParse({
        ...base,
        original: 'const t = "<redacted>";\n',
        modified: 'const t = process.env.TOKEN;\n',
      }).success,
    ).toBe(true);
  });

  it('needs a confirmation for a possible secret, and accepts it after one', () => {
    expect(messages({ ...base, modified: POSSIBLE })).toEqual([
      'Possible secret: src/a.ts, version B, line 1 looks like a hard-coded password, token, or key. Confirm it is not a real secret to send this change.',
    ]);
    expect(
      reviewRequestSchema.safeParse({ ...base, modified: POSSIBLE, acknowledgeSecretWarning: true })
        .success,
    ).toBe(true);
  });

  it('checks every additional changed file on its own', () => {
    const body = {
      ...base,
      additionalChanges: [
        { fileName: 'src/b.ts', original: 'x\n', modified: POSSIBLE },
        { fileName: 'src/c.ts', original: `t = "${TOKEN}"\n`, modified: 'y\n' },
      ],
    };
    const result = reviewRequestSchema.safeParse(body);
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toEqual([
      'additionalChanges.0.modified',
      'additionalChanges.1.original',
    ]);
    // A confirmation covers only its own file.
    expect(
      messages({
        ...body,
        acknowledgeSecretWarning: true,
        additionalChanges: [{ ...body.additionalChanges[0], acknowledgeSecretWarning: true }],
      }),
    ).toEqual([]);
    expect(
      messages({
        ...body,
        acknowledgeSecretWarning: true,
        additionalChanges: [body.additionalChanges[0]],
      }),
    ).toHaveLength(1);
  });

  it('applies to investigations, which resend the reviewed code', () => {
    const result = investigateRequestSchema.safeParse({
      review: { ...base, modified: `const t = "${TOKEN}";\n` },
      finding: {},
    });
    expect(
      result.error?.issues.some((issue) => issue.message.startsWith('Blocked: src/a.ts')),
    ).toBe(true);
  });
});
