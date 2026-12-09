/**
 * Conservative secret detection for code that is about to be sent to an AI
 * provider. Shared by the browser (immediate feedback) and the API (the actual
 * security boundary), so both apply exactly the same rules.
 *
 * It is deliberately narrow and will miss secrets it has no pattern for. It
 * never claims a file is free of secrets, and it never returns the matched text,
 * so findings are safe to show, log, or include in error messages.
 */

/**
 * - `high`: a recognizable credential format (private key, provider token).
 *   Such a file is never sent; there is no override.
 * - `possible`: looks like a hard-coded secret but could be a placeholder or a
 *   test value. The user may confirm it is not a real secret and send it.
 */
export type SecretConfidence = 'high' | 'possible';

export interface SecretFinding {
  /** Stable id of the rule that matched, e.g. `private-key`. */
  rule: string;
  /** What was found, in plain words, e.g. "a private key". */
  label: string;
  confidence: SecretConfidence;
  /** 1-based line of the first match of this rule. */
  line: number;
}

interface SecretRule {
  id: string;
  label: string;
  confidence: SecretConfidence;
  pattern: RegExp;
  /** Matches that are clearly placeholders or examples are ignored. */
  allow?: (match: string) => boolean;
}

const PLACEHOLDER =
  /(changeme|change_me|example|placeholder|your[_-]|xxx|<[^>]*>|\$\{|process\.env|os\.environ|getenv|\*{3,}|dummy|redacted|todo)/i;

const RULES: readonly SecretRule[] = [
  {
    id: 'private-key',
    label: 'a private key',
    confidence: 'high',
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----/,
  },
  {
    id: 'aws-access-key',
    label: 'an AWS access key ID',
    confidence: 'high',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
    allow: (match) => match.endsWith('EXAMPLE'),
  },
  {
    id: 'github-token',
    label: 'a GitHub token',
    confidence: 'high',
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/,
  },
  {
    id: 'anthropic-key',
    label: 'an Anthropic API key',
    confidence: 'high',
    pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/,
  },
  {
    id: 'openai-key',
    label: 'an OpenAI API key',
    confidence: 'high',
    pattern: /\bsk-(?:proj-|svcacct-)[A-Za-z0-9_-]{20,}/,
  },
  {
    id: 'google-api-key',
    label: 'a Google API key',
    confidence: 'high',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/,
  },
  {
    id: 'slack-token',
    label: 'a Slack token',
    confidence: 'high',
    pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  },
  {
    id: 'stripe-live-key',
    label: 'a Stripe live key',
    confidence: 'high',
    pattern: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}/,
  },
  {
    id: 'credentials-in-url',
    label: 'a URL with an embedded password',
    confidence: 'possible',
    pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"]+:[^\s/:@'"]{3,}@[^\s/'"]+/i,
    allow: (match) => PLACEHOLDER.test(match) || /:\/\/[^:]+:(?:password|pass|pwd)@/i.test(match),
  },
  {
    id: 'hardcoded-secret',
    label: 'a hard-coded password, token, or key',
    confidence: 'possible',
    pattern:
      /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key)["']?\s*[:=]\s*["'][^"'\s]{8,}["']/i,
    allow: (match) => PLACEHOLDER.test(match),
  },
  {
    id: 'jwt',
    label: 'a JSON Web Token',
    confidence: 'possible',
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  },
];

function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** At most one finding per rule (the first allowed match), in rule order. */
export function detectSecrets(text: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const rule of RULES) {
    const global = new RegExp(rule.pattern.source, `${rule.pattern.flags.replace('g', '')}g`);
    for (const match of text.matchAll(global)) {
      if (rule.allow?.(match[0])) continue;
      findings.push({
        rule: rule.id,
        label: rule.label,
        confidence: rule.confidence,
        line: lineOf(text, match.index),
      });
      break;
    }
  }
  return findings;
}

/** A finding in one version of a changed file (Stage 8.10). */
export interface ChangeSecretFinding extends SecretFinding {
  side: 'original' | 'modified';
}

/**
 * Secret findings in a changed file's two versions. A finding present in both
 * versions is reported once, for the modified version.
 */
export function detectChangeSecrets(original: string, modified: string): ChangeSecretFinding[] {
  const after = detectSecrets(modified).map((finding) => ({
    ...finding,
    side: 'modified' as const,
  }));
  const before = detectSecrets(original)
    .filter((finding) => !after.some((other) => other.rule === finding.rule))
    .map((finding) => ({ ...finding, side: 'original' as const }));
  return [...after, ...before];
}

/** Explanation for a changed-file finding, naming the file and version. Never includes the matched text. */
export function describeChangeSecretFinding(
  finding: ChangeSecretFinding,
  fileName: string | undefined,
): string {
  const where = `${fileName ?? 'The changed code'}, ${finding.side === 'original' ? 'version A' : 'version B'}, line ${finding.line}`;
  return finding.confidence === 'high'
    ? `Blocked: ${where} contains ${finding.label}. Code with credentials is never sent to the AI provider; replace the credential (for example with a placeholder) and review again.`
    : `Possible secret: ${where} looks like ${finding.label}. Confirm it is not a real secret to send this change.`;
}

/** User-facing explanation for one finding. Never includes the matched text. */
export function describeSecretFinding(finding: SecretFinding): string {
  return finding.confidence === 'high'
    ? `Blocked: contains ${finding.label} (line ${finding.line}). Files with credentials are never sent to the AI provider.`
    : `Possible secret: ${finding.label} (line ${finding.line}). Confirm it is not a real secret to send this file.`;
}

/** Shown wherever secret detection is mentioned: it is a safety net, not a guarantee. */
export const SECRET_SCAN_DISCLAIMER =
  'Secret detection checks for common credential formats only. It cannot find every secret; review files before sending them.';
