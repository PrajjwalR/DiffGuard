/**
 * Stage 8.4 (ADR-051): an optional security focus, added to whichever review
 * prompt applies (single file, related files, repository map, or several
 * changed files). The base prompts are unchanged; the focused version is
 * `<base version>+security-v1`.
 */
export const SECURITY_FOCUS_VERSION = 'security-v1';

export const SECURITY_FOCUS_RULE = `## Security focus
The user asked for a security-focused review. Report only security defects the change introduces or exposes; do not report other bugs in this review. Look for: injection (SQL, shell commands, templates, file paths and path traversal), broken authentication or authorization (missing, weakened, or inverted checks; privilege escalation; access to other users' data), exposure of secrets or personal data (in logs, error messages, responses, or URLs), unsafe deserialization or evaluation of input, cross-site scripting and unsafe HTML, server-side request forgery and unvalidated redirects, weak or misused cryptography and randomness, missing validation of input at a trust boundary, and race conditions with a security impact.

For each finding, name the untrusted source and the sensitive sink, and show the path between them in the shown code. Input is untrusted when shown code receives it from a request, a file, the environment, or another process; the parameters of a request handler are attacker-controlled by definition. If only unshown code could make the input attacker-controlled, use confidence medium and say which link is assumed, or ask the question in missingContext instead of reporting a finding. Use the category "security". Severity by impact: critical for remote code execution, authentication bypass, or broad data exposure; high for privilege escalation or injection with a realistic path; medium for exposure that needs unusual conditions; low for a concrete defense-in-depth weakness. A change with no security defect gets an empty findings array.

`;

/** Adds the security focus before the severity rules of any review system prompt. */
export function withSecurityFocus(system: string): string {
  const marker = '## Severity';
  const index = system.indexOf(marker);
  if (index < 0) throw new Error('Prompt layout changed: "## Severity" not found');
  return `${system.slice(0, index)}${SECURITY_FOCUS_RULE}${system.slice(index)}`;
}
