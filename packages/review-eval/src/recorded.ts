/**
 * Model answers recorded in live evaluation runs (Gemini free tier), replayed
 * through the real pipeline in tests so behaviour that was correct stays
 * correct. Locations are in the model's output format.
 */
export interface RecordedAnswer {
  caseId: string;
  recordedOn: string;
  /** The model's output: the context schema (multi-file) or the diff-only schema. */
  output: {
    overallAssessment: string;
    majorRisk: string | null;
    missingContext?: string[];
    findings: unknown[];
  };
}

const finding = (fields: {
  title: string;
  file: string;
  lines: [number, number];
  evidence: string;
  related: { file: string; lines: [number, number]; evidence: string; relationship: string }[];
}) => ({
  title: fields.title,
  severity: 'high',
  category: 'regression',
  summary: fields.title,
  explanation: fields.title,
  whyIncorrect: fields.title,
  trigger: 'Normal use.',
  impact: 'Wrong behaviour.',
  location: {
    file: fields.file,
    side: 'modified',
    startLine: fields.lines[0],
    endLine: fields.lines[1],
  },
  evidence: fields.evidence,
  remediation: 'Update the caller.',
  confidence: 'high',
  related: fields.related.map((related) => ({
    location: {
      file: related.file,
      side: 'modified',
      startLine: related.lines[0],
      endLine: related.lines[1],
    },
    relationship: related.relationship,
    evidence: related.evidence,
  })),
});

/** Phase 8.5 multi-file suite, 2026-12-08: all three cross-file bugs found. */
export const RECORDED_MULTI: readonly RecordedAnswer[] = [
  {
    caseId: 'multi-return-type',
    recordedOn: '2026-12-08',
    output: {
      overallAssessment: 'price now returns a string, which cart adds to a number.',
      majorRisk: null,
      missingContext: [],
      findings: [
        finding({
          title: 'Adding string prices to numbers in cart.ts total calculation',
          file: 'src/cart.ts',
          lines: [3, 4],
          evidence:
            'export function total(items: number[], shipping = 0): number {\n  return items.reduce((sum, cents) => sum + price(cents), shipping);',
          related: [
            {
              file: 'src/price.ts',
              lines: [1, 2],
              evidence:
                'export function price(cents: number): string {\n  return (cents / 100).toFixed(2);',
              relationship: 'returns a string instead of a number',
            },
          ],
        }),
      ],
    },
  },
  {
    caseId: 'multi-renamed-field',
    recordedOn: '2026-12-08',
    output: {
      overallAssessment: 'User.fullName was renamed, profile.js still reads it.',
      majorRisk: null,
      missingContext: [],
      findings: [
        finding({
          title: 'profile.js accesses renamed User property fullName',
          file: 'src/profile.js',
          lines: [2, 2],
          evidence: '  const label = `Profile of ${user.fullName}`;',
          related: [
            {
              file: 'src/user.ts',
              lines: [3, 3],
              evidence: '  name: string;',
              relationship: 'defines the property as name instead of fullName',
            },
          ],
        }),
      ],
    },
  },
  {
    caseId: 'multi-arg-order',
    recordedOn: '2026-12-08',
    output: {
      overallAssessment: 'createOrder parameters were swapped; checkout was not updated.',
      majorRisk: null,
      missingContext: [],
      findings: [
        finding({
          title: 'Argument order mismatch between checkout and createOrder',
          file: 'src/orders.ts',
          lines: [1, 1],
          evidence: 'export function createOrder(items: string[], userId: string) {',
          related: [
            {
              file: 'src/checkout.js',
              lines: [4, 4],
              evidence: '  const order = createOrder(session.userId, session.cart);',
              relationship: 'calls createOrder with arguments in the old order',
            },
          ],
        }),
      ],
    },
  },
];

/**
 * Stage 8.5 security suite (security focus), 2026-12-08: six vulnerabilities
 * found, each naming its source and sink. Single-file, diff-only output.
 */
export const RECORDED_SECURITY: readonly RecordedAnswer[] = [
  {
    caseId: 'ts-auth-inverted',
    recordedOn: '2026-12-08',
    output: {
      overallAssessment: 'Recorded security-focused review.',
      majorRisk: null,
      findings: [
        {
          title: 'Privilege Inversion in User Deletion',
          severity: 'critical',
          category: 'security',
          summary:
            'The authorization check for administrative users was inverted, allowing non-admin actors to perform deletions while blocking admins.',
          explanation:
            'The original code checked if the actor was not an admin (!actor.isAdmin) and threw an error. The modified code removes the negation, causing it to throw an error when actor.isAdmin is true and permitting execution when actor.isAdmin is false.',
          whyIncorrect:
            'An administrative function should restrict access to non-admins, but this change restricts admins and permits non-admins.',
          trigger: 'Calling deleteUser with an actor where isAdmin is false.',
          impact:
            'Any non-administrative user can invoke deleteUser and successfully remove records from the database via db.remove(id).',
          evidence: "  if (actor.isAdmin) {\n    throw new Error('Forbidden');\n  }",
          remediation:
            'Restore the negation operator on actor.isAdmin so that non-admins are blocked.',
          confidence: 'high',
          location: { side: 'modified', startLine: 2, endLine: 4 },
        },
      ],
    },
  },
  {
    caseId: 'py-sql-injection',
    recordedOn: '2026-12-08',
    output: {
      overallAssessment: 'Recorded security-focused review.',
      majorRisk: null,
      findings: [
        {
          title: 'SQL Injection via formatted email parameter',
          severity: 'critical',
          category: 'security',
          summary:
            'The email parameter is directly interpolated into the SQL query string using an f-string instead of parameterized queries.',
          explanation:
            'The function `find_user` takes an `email` argument which is interpolated directly into the SQL string via an f-string at line 3. Because database queries should use parameterized inputs to separate code from data, embedding raw input allows an attacker to inject arbitrary SQL statements.',
          whyIncorrect:
            'Switching from parameterized queries (`%s`, `(email,)`) to f-string interpolation removes the query abstraction protection, exposing the database to SQL injection attacks.',
          trigger:
            "Passing a crafted string containing SQL commands (e.g., `' OR '1'='1`) as the `email` argument.",
          impact:
            'An attacker can bypass authentication, read unauthorized data from other tables, modify, or delete database contents.',
          evidence: '    cur.execute(f"SELECT id, name FROM users WHERE email = \'{email}\'")',
          remediation:
            'Revert to using parameterized queries: cur.execute("SELECT id, name FROM users WHERE email = %s", (email,))',
          confidence: 'high',
          location: { side: 'modified', startLine: 3, endLine: 3 },
        },
      ],
    },
  },
  {
    caseId: 'py-path-traversal',
    recordedOn: '2026-12-08',
    output: {
      overallAssessment: 'Recorded security-focused review.',
      majorRisk: null,
      findings: [
        {
          title: 'Path Traversal in read_upload allowing arbitrary file read',
          severity: 'critical',
          category: 'security',
          summary:
            'The removal of path traversal checks allows untrusted input to access files outside the intended base directory.',
          explanation:
            "The function read_upload accepts base_dir and name parameters. Previously, it checked if '/' was in name or if name started with '.', preventing path traversal. The modified version removes this check entirely and passes name directly to os.path.join. An attacker controlling name can pass a string containing directory traversal sequences (e.g., '../../etc/passwd'), causing os.path.join to evaluate an absolute path or escape the base_dir.",
          whyIncorrect:
            'Removing security checks against path traversal on user-supplied file names exposes sensitive system files.',
          trigger:
            "Calling read_upload with a name parameter containing path traversal sequences, such as '../../etc/passwd'.",
          impact: 'Unauthorized disclosure of sensitive system files and application data.',
          evidence:
            'def read_upload(base_dir, name):\n    with open(os.path.join(base_dir, name)) as handle:\n        return handle.read()',
          remediation:
            'Re-add validation to ensure that the resolved path stays strictly within the intended base directory, or restore the checks preventing path traversal characters and leading dots.',
          confidence: 'high',
          location: { side: 'modified', startLine: 3, endLine: 5 },
        },
      ],
    },
  },
  {
    caseId: 'js-xss-innerhtml',
    recordedOn: '2026-12-08',
    output: {
      overallAssessment: 'Recorded security-focused review.',
      majorRisk: null,
      findings: [
        {
          title: 'Cross-Site Scripting (XSS) via unvalidated parameter in innerHTML',
          severity: 'high',
          category: 'security',
          summary:
            'Using element.innerHTML with unsanitized parameters allows arbitrary HTML and script injection.',
          explanation:
            "The code extracts the 'name' parameter from the unverified params input and concatenates it directly into an HTML string assigned to element.innerHTML. Since element.innerHTML parses the string as HTML, any HTML tags or JavaScript event handlers supplied in the 'name' parameter will be interpreted and executed.",
          whyIncorrect:
            'Assigning untrusted input to innerHTML without sanitization violates secure coding practices and introduces an XSS vulnerability, replacing the previously secure use of textContent.',
          trigger:
            "A URL or parameter source where the 'name' parameter contains malicious HTML or JavaScript, such as `<img src=x onerror=alert(1)>`.",
          impact:
            "Arbitrary script execution in the user's browser, potentially leading to session hijacking, credential theft, or unauthorized actions performed on behalf of the user.",
          evidence: "  element.innerHTML = '<b>Hello, ' + params.get('name') + '</b>';",
          remediation:
            'Revert to using element.textContent or use a secure HTML sanitization library before assigning to innerHTML.',
          confidence: 'high',
          location: { side: 'modified', startLine: 2, endLine: 2 },
        },
      ],
    },
  },
  {
    caseId: 'sec-secret-logged',
    recordedOn: '2026-12-08',
    output: {
      overallAssessment: 'Recorded security-focused review.',
      majorRisk: null,
      findings: [
        {
          title: 'API Key Exposed in Log Message',
          severity: 'high',
          category: 'security',
          summary: 'The application logs the sensitive api_key parameter in plain text.',
          explanation:
            'The modified code logs the value of api_key directly using log.info() on line 6. Since api_key represents a secret credential, recording it in the logs violates security best practices and exposes secrets to anyone with read access to the log files.',
          whyIncorrect:
            'Secrets and credentials should never be logged in plain text because log files are often stored with weaker access controls than secrets managers or databases.',
          trigger: 'Any call to call_api() with a valid session, url, and api_key.',
          impact:
            'Leakage of sensitive authentication credentials in log outputs, enabling unauthorized access to downstream APIs.',
          evidence: '    log.info("calling %s with key %s", url, api_key)',
          remediation:
            'Remove the api_key parameter from the log statement or redact/mask it before logging.',
          confidence: 'high',
          location: { side: 'modified', startLine: 6, endLine: 6 },
        },
      ],
    },
  },
  {
    caseId: 'sec-eval-input',
    recordedOn: '2026-12-08',
    output: {
      overallAssessment: 'Recorded security-focused review.',
      majorRisk: null,
      findings: [
        {
          title: 'Remote Code Execution via eval on request body',
          severity: 'critical',
          category: 'security',
          summary:
            'Using eval to parse the request body allows execution of arbitrary attacker-supplied JavaScript code.',
          explanation:
            'The function parseSettings takes an HTTP request object and passes request.body directly into eval wrapped in parentheses. Because request.body originates from an external request, an attacker can supply arbitrary JavaScript payloads instead of serialized data.',
          whyIncorrect:
            'eval executes any string passed to it as code, whereas JSON.parse only parses data structures. Passing untrusted input to eval is extremely dangerous and compromises server integrity.',
          trigger:
            'An HTTP request containing malicious JavaScript code in the body sent to parseSettings.',
          impact:
            'Remote code execution on the server hosting this code, potentially leading to full system compromise.',
          evidence: "  return eval('(' + request.body + ')');",
          remediation: 'Revert the change and use JSON.parse(request.body) instead of eval.',
          confidence: 'high',
          location: { side: 'modified', startLine: 2, endLine: 2 },
        },
      ],
    },
  },
  {
    caseId: 'sec-missing-ownership',
    recordedOn: '2026-12-08',
    output: {
      overallAssessment: 'Recorded security-focused review.',
      majorRisk: null,
      findings: [
        {
          title: 'Missing Authorization Check Leading to IDOR',
          severity: 'critical',
          category: 'security',
          summary: 'Removing the invoice ownership check allows any user to access any invoice.',
          explanation:
            "The original code verified that the fetched invoice's owner_id matched current_user.id before returning it. The modified code only checks if the invoice exists (is not None), omitting the authorization comparison entirely.",
          whyIncorrect:
            'It permits horizontal privilege escalation where users can read sensitive data belonging to other users.',
          trigger:
            'A user calls get_invoice with a valid invoice_id that belongs to a different user.',
          impact:
            'Unauthorized disclosure of sensitive financial or personal invoice data across users.',
          evidence: '    if invoice is None:\n        raise PermissionError("not allowed")',
          remediation:
            'Restore the ownership check to verify that invoice.owner_id == current_user.id.',
          confidence: 'high',
          location: { side: 'modified', startLine: 3, endLine: 4 },
        },
      ],
    },
  },
];
