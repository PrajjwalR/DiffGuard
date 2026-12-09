import { describe, expect, it } from 'vitest';
import { contextFileSchema } from './context.js';
import { reviewRequestSchema } from './review.js';
import { describeSecretFinding, detectSecrets } from './secrets.js';

// Fake credentials are assembled at runtime so this file never contains a
// literal token that push protection or other secret scanners would flag.
const join = (...parts: string[]) => parts.join('');
const FAKE = {
  privateKey: join(
    '-----BEGIN ',
    'RSA PRIVATE',
    ' KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
  ),
  aws: join('AKIA', 'Z3Q5W7Y9B2D4F6H8'),
  github: join('gh', 'p_', 'a'.repeat(36)),
  anthropic: join('sk-', 'ant-', 'api03-', 'b'.repeat(40)),
  openai: join('sk-', 'proj-', 'c'.repeat(40)),
  google: join('AI', 'za', 'd'.repeat(35)),
  slack: join('xo', 'xb-', '1234567890-abcdef'),
  stripe: join('sk', '_live_', 'e'.repeat(24)),
  jwt: join('ey', 'J', 'f'.repeat(16), '.', 'ey', 'J', 'g'.repeat(16), '.', 'h'.repeat(16)),
};

const rulesOf = (text: string) => detectSecrets(text).map((f) => [f.rule, f.confidence]);

describe('detectSecrets', () => {
  it.each([
    ['private-key', FAKE.privateKey],
    ['aws-access-key', `const id = "${FAKE.aws}";`],
    ['github-token', `token: ${FAKE.github}`],
    ['anthropic-key', `ANTHROPIC_API_KEY=${FAKE.anthropic}`],
    ['openai-key', `key = '${FAKE.openai}'`],
    ['google-api-key', `apiKey: "${FAKE.google}"`],
    ['slack-token', FAKE.slack],
    ['stripe-live-key', FAKE.stripe],
  ])('flags %s with high confidence', (rule, text) => {
    expect(rulesOf(text)).toContainEqual([rule, 'high']);
  });

  it.each([
    ['hardcoded-secret', 'const password = "hunter2hunter2";'],
    ['hardcoded-secret', 'api_key: "9f8e7d6c5b4a3210"'],
    ['credentials-in-url', 'const db = "postgres://admin:s3cretpw@db.internal:5432/app";'],
    ['jwt', `Authorization: Bearer ${FAKE.jwt}`],
  ])('flags %s as a possible secret', (rule, text) => {
    expect(rulesOf(text)).toContainEqual([rule, 'possible']);
  });

  it.each([
    'const password = process.env.DB_PASSWORD;',
    'const password = "changeme";',
    'apiKey: "<your-api-key>"',
    'password: "${PASSWORD}"',
    `const id = "${join('AKIA', 'IOSFODNN7', 'EXAMPLE')}";`,
    'const url = "postgres://user:password@localhost/db";',
    'function checkPassword(input) { return input.length > 8; }',
    'const secret = getSecret();',
  ])('does not flag placeholders or ordinary code: %s', (text) => {
    expect(detectSecrets(text)).toEqual([]);
  });

  it('reports the line of the first match and never the matched text', () => {
    const [finding] = detectSecrets(`line one\nline two\nkey = ${FAKE.github}\n`);
    expect(finding).toMatchObject({ rule: 'github-token', line: 3 });
    expect(JSON.stringify(finding)).not.toContain(FAKE.github);
    expect(describeSecretFinding(finding!)).not.toContain(FAKE.github);
    expect(describeSecretFinding(finding!)).toMatch(/^Blocked: contains a GitHub token \(line 3\)/);
  });
});

describe('server-side enforcement in contextFileSchema', () => {
  const file = (content: string, acknowledgeSecretWarning?: boolean) => ({
    path: 'src/config.ts',
    content,
    ...(acknowledgeSecretWarning === undefined ? {} : { acknowledgeSecretWarning }),
  });

  it('rejects high-confidence credentials, even when acknowledged', () => {
    for (const ack of [undefined, true]) {
      const result = contextFileSchema.safeParse(
        file(`export const KEY = "${FAKE.anthropic}";`, ack),
      );
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toMatch(/Blocked: contains an Anthropic API key/);
    }
  });

  it('rejects possible secrets unless the user acknowledged them', () => {
    const content = 'const password = "hunter2hunter2";';
    const rejected = contextFileSchema.safeParse(file(content));
    expect(rejected.success).toBe(false);
    expect(rejected.error?.issues[0]?.message).toMatch(
      /^Possible secret: .* Confirm it is not a real secret/,
    );
    expect(contextFileSchema.safeParse(file(content, true)).success).toBe(true);
  });

  it('never alters the content it accepts', () => {
    const content = 'const password = "hunter2hunter2";\n';
    expect(contextFileSchema.parse(file(content, true)).content).toBe(content);
  });

  it('applies to manually added context in review requests', () => {
    const result = reviewRequestSchema.safeParse({
      original: 'a',
      modified: 'b',
      context: [{ path: 'id_rsa.txt', content: FAKE.privateKey }],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['context', 0, 'content']);
  });
});
