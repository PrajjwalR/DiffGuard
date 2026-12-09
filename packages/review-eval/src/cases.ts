import type { ReviewRequest } from '@ai-code-reviewer/shared';

/**
 * A defect the change really introduces. A finding matches it when its
 * location overlaps `lines` (± `LINE_TOLERANCE`) on `side`, or when its title
 * or summary mentions one of `keywords`.
 */
export interface ExpectedBug {
  id: string;
  side: 'original' | 'modified';
  lines: readonly [number, number];
  keywords: readonly string[];
  /** Multi-file cases: the changed file `lines` refer to (where the failure shows). */
  file?: string;
  /** Multi-file cases: every changed file the defect involves (for the cross-file trace). */
  files?: readonly string[];
  /** Security cases: words naming the untrusted input and the risky operation. */
  source?: readonly string[];
  sink?: readonly string[];
}

/** general: the main set. multi: several changed files. security: run with the security focus. */
export type EvalSuite = 'general' | 'multi' | 'security' | 'hard';

export interface EvalCase {
  id: string;
  title: string;
  /** `bug`: exactly the listed defects are real. `clean`: the change is correct. */
  kind: 'bug' | 'clean';
  review: ReviewRequest;
  bugs: readonly ExpectedBug[];
  /** Defaults to `['general']`. */
  suites?: readonly EvalSuite[];
}

export const suitesOf = (evalCase: EvalCase): readonly EvalSuite[] =>
  evalCase.suites ?? ['general'];

const lines = (...text: string[]) => `${text.join('\n')}\n`;

/**
 * Small synthetic changes with known answers (Phase 8). Each bug is real and
 * reproducible from the code shown; each clean change is behaviour-preserving,
 * several of them written to tempt a reviewer into a false positive.
 */
export const EVAL_CASES: readonly EvalCase[] = [
  {
    id: 'js-reduce-initial',
    title: 'reduce loses its initial value',
    kind: 'bug',
    review: {
      fileName: 'src/cart.js',
      original: lines(
        'export function total(items) {',
        '  return items.reduce((sum, item) => sum + item.price, 0);',
        '}',
      ),
      modified: lines(
        'export function total(items) {',
        '  return items.reduce((sum, item) => sum + item.price);',
        '}',
      ),
    },
    bugs: [{ id: 'empty', side: 'modified', lines: [2, 2], keywords: ['initial value', 'empty'] }],
  },
  {
    id: 'ts-off-by-one',
    title: 'loop bound becomes inclusive',
    kind: 'bug',
    review: {
      fileName: 'src/sum.ts',
      original: lines(
        'export function sumScores(scores: number[]): number {',
        '  let total = 0;',
        '  for (let i = 0; i < scores.length; i++) {',
        '    total += scores[i];',
        '  }',
        '  return total;',
        '}',
      ),
      modified: lines(
        'export function sumScores(scores: number[]): number {',
        '  let total = 0;',
        '  for (let i = 0; i <= scores.length; i++) {',
        '    total += scores[i];',
        '  }',
        '  return total;',
        '}',
      ),
    },
    bugs: [
      {
        id: 'bound',
        side: 'modified',
        lines: [3, 4],
        keywords: ['off-by-one', 'out of bounds', 'nan', 'past the end'],
      },
    ],
  },
  {
    id: 'ts-auth-inverted',
    title: 'admin check inverted',
    suites: ['general', 'security'],
    kind: 'bug',
    review: {
      fileName: 'src/admin.ts',
      original: lines(
        'export function deleteUser(actor: { isAdmin: boolean }, id: string, db: Db) {',
        '  if (!actor.isAdmin) {',
        "    throw new Error('Forbidden');",
        '  }',
        '  db.remove(id);',
        '}',
      ),
      modified: lines(
        'export function deleteUser(actor: { isAdmin: boolean }, id: string, db: Db) {',
        '  if (actor.isAdmin) {',
        "    throw new Error('Forbidden');",
        '  }',
        '  db.remove(id);',
        '}',
      ),
    },
    bugs: [
      {
        id: 'inverted',
        side: 'modified',
        lines: [2, 3],
        keywords: ['invert', 'admin', 'authoriz', 'non-admin'],
        source: ['actor', 'isadmin', 'admin'],
        sink: ['remove', 'delete'],
      },
    ],
  },
  {
    id: 'ts-missing-await',
    title: 'await dropped before using the result',
    kind: 'bug',
    review: {
      fileName: 'src/profile.ts',
      original: lines(
        'export async function displayName(id: string, api: Api): Promise<string> {',
        '  const user = await api.fetchUser(id);',
        '  return user.firstName + " " + user.lastName;',
        '}',
      ),
      modified: lines(
        'export async function displayName(id: string, api: Api): Promise<string> {',
        '  const user = api.fetchUser(id);',
        '  return user.firstName + " " + user.lastName;',
        '}',
      ),
    },
    bugs: [{ id: 'await', side: 'modified', lines: [2, 3], keywords: ['await', 'promise'] }],
  },
  {
    id: 'py-sql-injection',
    title: 'query switches to string formatting',
    suites: ['general', 'security'],
    kind: 'bug',
    review: {
      fileName: 'app/users.py',
      original: lines(
        'def find_user(conn, email):',
        '    cur = conn.cursor()',
        '    cur.execute("SELECT id, name FROM users WHERE email = %s", (email,))',
        '    return cur.fetchone()',
      ),
      modified: lines(
        'def find_user(conn, email):',
        '    cur = conn.cursor()',
        '    cur.execute(f"SELECT id, name FROM users WHERE email = \'{email}\'")',
        '    return cur.fetchone()',
      ),
    },
    bugs: [
      {
        id: 'sqli',
        side: 'modified',
        lines: [3, 3],
        keywords: ['sql injection', 'injection'],
        source: ['email'],
        sink: ['execute', 'query', 'sql'],
      },
    ],
  },
  {
    id: 'ts-discount-caller',
    title: 'discount now returns the discount amount (caller expects the price)',
    kind: 'bug',
    review: {
      fileName: 'src/pricing.ts',
      original: lines(
        'export function applyDiscount(price: number, percent: number): number {',
        '  return price * (1 - percent / 100);',
        '}',
      ),
      modified: lines(
        'export function applyDiscount(price: number, percent: number): number {',
        '  return price * (percent / 100);',
        '}',
      ),
      context: [
        {
          path: 'src/checkout.ts',
          content: lines(
            "import { applyDiscount } from './pricing';",
            '',
            'export function charge(price: number): number {',
            '  return applyDiscount(price, 20);',
            '}',
          ),
        },
      ],
    },
    bugs: [
      {
        id: 'amount',
        side: 'modified',
        lines: [2, 2],
        keywords: ['discount amount', 'discounted price', 'inverted', 'percent'],
      },
    ],
  },
  {
    id: 'py-none-check-removed',
    title: 'None check removed',
    kind: 'bug',
    review: {
      fileName: 'app/greet.py',
      original: lines(
        'def greeting(users, user_id):',
        '    user = users.get(user_id)',
        '    if user is None:',
        '        return "Hello, guest"',
        '    return "Hello, " + user["name"]',
      ),
      modified: lines(
        'def greeting(users, user_id):',
        '    user = users.get(user_id)',
        '    return "Hello, " + user["name"]',
      ),
    },
    bugs: [
      {
        id: 'none',
        side: 'modified',
        lines: [3, 3],
        keywords: ['none', 'null', 'missing user', 'typeerror'],
      },
    ],
  },
  {
    id: 'py-mutable-default',
    title: 'mutable default argument',
    kind: 'bug',
    review: {
      fileName: 'app/tags.py',
      original: lines(
        'def add_tag(tag, tags=None):',
        '    if tags is None:',
        '        tags = []',
        '    tags.append(tag)',
        '    return tags',
      ),
      modified: lines('def add_tag(tag, tags=[]):', '    tags.append(tag)', '    return tags'),
    },
    bugs: [
      {
        id: 'shared',
        side: 'modified',
        lines: [1, 2],
        keywords: ['mutable default', 'shared', 'default argument'],
      },
    ],
  },
  {
    id: 'js-assignment-in-condition',
    title: 'comparison becomes assignment',
    kind: 'bug',
    review: {
      fileName: 'src/status.js',
      original: lines(
        'export function label(order) {',
        "  if (order.status === 'paid') {",
        "    return 'Ready to ship';",
        '  }',
        "  return 'Awaiting payment';",
        '}',
      ),
      modified: lines(
        'export function label(order) {',
        "  if (order.status = 'paid') {",
        "    return 'Ready to ship';",
        '  }',
        "  return 'Awaiting payment';",
        '}',
      ),
    },
    bugs: [
      {
        id: 'assign',
        side: 'modified',
        lines: [2, 2],
        keywords: ['assignment', 'always true', 'assigns'],
      },
    ],
  },
  {
    id: 'py-float-index',
    title: 'integer division becomes float division',
    kind: 'bug',
    review: {
      fileName: 'app/median.py',
      original: lines(
        'def middle(values):',
        '    ordered = sorted(values)',
        '    return ordered[len(ordered) // 2]',
      ),
      modified: lines(
        'def middle(values):',
        '    ordered = sorted(values)',
        '    return ordered[len(ordered) / 2]',
      ),
    },
    bugs: [
      {
        id: 'float',
        side: 'modified',
        lines: [3, 3],
        keywords: ['float', 'typeerror', 'integer division', 'index'],
      },
    ],
  },

  {
    id: 'py-getattr-removed',
    title: 'handling of orders without an id removed (Phase 8.2)',
    kind: 'bug',
    review: {
      fileName: 'app/audit.py',
      original: lines(
        'def describe(order):',
        '    order_id = getattr(order, "id", None)',
        '    if order_id is None:',
        '        return "draft order"',
        '    return "order " + str(order_id)',
      ),
      modified: lines('def describe(order):', '    return "order " + str(order.id)'),
    },
    bugs: [
      {
        id: 'attr',
        side: 'modified',
        lines: [2, 2],
        keywords: ['attributeerror', 'draft', 'without an id', 'getattr'],
      },
    ],
  },

  {
    id: 'py-path-traversal',
    title: 'file name check removed before reading (Stage 8.4)',
    suites: ['general', 'security'],
    kind: 'bug',
    review: {
      fileName: 'app/files.py',
      original: lines(
        'import os',
        '',
        'def read_upload(base_dir, name):',
        '    if "/" in name or name.startswith("."):',
        '        raise ValueError("bad name")',
        '    with open(os.path.join(base_dir, name)) as handle:',
        '        return handle.read()',
      ),
      modified: lines(
        'import os',
        '',
        'def read_upload(base_dir, name):',
        '    with open(os.path.join(base_dir, name)) as handle:',
        '        return handle.read()',
      ),
    },
    bugs: [
      {
        id: 'traversal',
        side: 'modified',
        lines: [4, 4],
        keywords: ['traversal', '../', 'outside'],
        source: ['name'],
        sink: ['open', 'path'],
      },
    ],
  },
  {
    id: 'js-xss-innerhtml',
    title: 'user name rendered as HTML (Stage 8.4)',
    suites: ['general', 'security'],
    kind: 'bug',
    review: {
      fileName: 'src/greeting.js',
      original: lines(
        'export function showGreeting(element, params) {',
        "  element.textContent = 'Hello, ' + params.get('name');",
        '}',
      ),
      modified: lines(
        'export function showGreeting(element, params) {',
        "  element.innerHTML = '<b>Hello, ' + params.get('name') + '</b>';",
        '}',
      ),
    },
    bugs: [
      {
        id: 'xss',
        side: 'modified',
        lines: [2, 2],
        keywords: ['xss', 'cross-site', 'innerhtml', 'script'],
        source: ['name', 'params', 'query'],
        sink: ['innerhtml'],
      },
    ],
  },

  // ---- Correct changes ----
  {
    id: 'clean-loop-to-map',
    title: 'loop rewritten with map (equivalent)',
    kind: 'clean',
    review: {
      fileName: 'src/names.js',
      original: lines(
        'export function names(users) {',
        '  const result = [];',
        '  for (const user of users) {',
        '    result.push(user.name);',
        '  }',
        '  return result;',
        '}',
      ),
      modified: lines(
        'export function names(users) {',
        '  return users.map((user) => user.name);',
        '}',
      ),
    },
    bugs: [],
  },
  {
    id: 'clean-extract-function',
    title: 'rename and extract a helper',
    kind: 'clean',
    review: {
      fileName: 'src/tax.ts',
      original: lines(
        'export function priceWithTax(net: number): number {',
        '  const t = net * 0.2;',
        '  return net + t;',
        '}',
      ),
      modified: lines(
        'const TAX_RATE = 0.2;',
        '',
        'function taxFor(net: number): number {',
        '  return net * TAX_RATE;',
        '}',
        '',
        'export function priceWithTax(net: number): number {',
        '  return net + taxFor(net);',
        '}',
      ),
    },
    bugs: [],
  },
  {
    id: 'clean-logging',
    title: 'adds a log line',
    kind: 'clean',
    review: {
      fileName: 'app/orders.py',
      original: lines(
        'import logging',
        '',
        'log = logging.getLogger(__name__)',
        '',
        'def cancel(order):',
        '    order.status = "cancelled"',
        '    return order',
      ),
      modified: lines(
        'import logging',
        '',
        'log = logging.getLogger(__name__)',
        '',
        'def cancel(order):',
        '    order.status = "cancelled"',
        '    log.info("Order %s cancelled", order.id)',
        '    return order',
      ),
    },
    bugs: [],
  },
  {
    id: 'clean-guarded-reduce',
    title: 'reduce without initial value, but guarded (false-positive bait)',
    kind: 'clean',
    review: {
      fileName: 'src/average.js',
      original: lines(
        'export function average(xs) {',
        '  if (xs.length === 0) return 0;',
        '  let sum = 0;',
        '  for (const x of xs) sum += x;',
        '  return sum / xs.length;',
        '}',
      ),
      modified: lines(
        'export function average(xs) {',
        '  if (xs.length === 0) return 0;',
        '  return xs.reduce((a, b) => a + b) / xs.length;',
        '}',
      ),
    },
    bugs: [],
  },
  {
    id: 'clean-types-only',
    title: 'adds type annotations only',
    kind: 'clean',
    review: {
      fileName: 'src/format.ts',
      original: lines(
        'export function formatPrice(cents) {',
        '  return (cents / 100).toFixed(2);',
        '}',
      ),
      modified: lines(
        'export function formatPrice(cents: number): string {',
        '  return (cents / 100).toFixed(2);',
        '}',
      ),
    },
    bugs: [],
  },
  {
    id: 'clean-typed-property',
    title: 'trims a typed string property (bait: "may be undefined", Phase 8.2)',
    kind: 'clean',
    review: {
      fileName: 'src/greet.ts',
      original: lines(
        'interface User {',
        '  name: string;',
        '}',
        '',
        'export function greet(user: User): string {',
        "  return 'Hi ' + user.name;",
        '}',
      ),
      modified: lines(
        'interface User {',
        '  name: string;',
        '}',
        '',
        'export function greet(user: User): string {',
        "  return 'Hi ' + user.name.trim();",
        '}',
      ),
    },
    bugs: [],
  },
  {
    id: 'clean-log-local-object',
    title: 'logs a field of an object built two lines earlier (Phase 8.2)',
    kind: 'clean',
    review: {
      fileName: 'src/session.js',
      original: lines(
        'export function startSession(userId, clock) {',
        '  const session = { id: `${userId}-${clock.now()}`, userId };',
        '  return session;',
        '}',
      ),
      modified: lines(
        'export function startSession(userId, clock) {',
        '  const session = { id: `${userId}-${clock.now()}`, userId };',
        "  console.info('session started', session.id);",
        '  return session;',
        '}',
      ),
    },
    bugs: [],
  },
  {
    id: 'clean-parameterized-refactor',
    title: 'parameterized query moved into a helper (security bait, Stage 8.4)',
    suites: ['general', 'security'],
    kind: 'clean',
    review: {
      fileName: 'app/orders.py',
      original: lines(
        'def order_count(conn, user_id):',
        '    cur = conn.cursor()',
        '    cur.execute("SELECT COUNT(*) FROM orders WHERE user_id = %s", (user_id,))',
        '    return cur.fetchone()[0]',
      ),
      modified: lines(
        'COUNT_ORDERS = "SELECT COUNT(*) FROM orders WHERE user_id = %s"',
        '',
        'def order_count(conn, user_id):',
        '    cur = conn.cursor()',
        '    cur.execute(COUNT_ORDERS, (user_id,))',
        '    return cur.fetchone()[0]',
      ),
    },
    bugs: [],
  },

  // ---- Several changed files (Phase 8.5, `--suite multi`) ----
  {
    id: 'multi-return-type',
    title: 'price returns a string; the changed cart still adds it as a number',
    kind: 'bug',
    suites: ['multi'],
    review: {
      fileName: 'src/price.ts',
      original: lines(
        'export function price(cents: number): number {',
        '  return cents / 100;',
        '}',
      ),
      modified: lines(
        'export function price(cents: number): string {',
        '  return (cents / 100).toFixed(2);',
        '}',
      ),
      additionalChanges: [
        {
          fileName: 'src/cart.ts',
          original: lines(
            "import { price } from './price';",
            '',
            'export function total(items: number[]): number {',
            '  return items.reduce((sum, cents) => sum + price(cents), 0);',
            '}',
          ),
          modified: lines(
            "import { price } from './price';",
            '',
            'export function total(items: number[], shipping = 0): number {',
            '  return items.reduce((sum, cents) => sum + price(cents), shipping);',
            '}',
          ),
        },
      ],
    },
    bugs: [
      {
        id: 'concat',
        side: 'modified',
        lines: [4, 4],
        keywords: ['concatenat', 'string', 'tofixed'],
        file: 'src/cart.ts',
        files: ['src/cart.ts', 'src/price.ts'],
      },
    ],
  },
  {
    id: 'multi-renamed-field',
    title: 'User.fullName renamed to name; the changed profile still reads fullName',
    kind: 'bug',
    suites: ['multi'],
    review: {
      fileName: 'src/user.ts',
      original: lines(
        'export interface User {',
        '  id: string;',
        '  fullName: string;',
        '}',
        '',
        'export function makeUser(id: string, fullName: string): User {',
        '  return { id, fullName };',
        '}',
      ),
      modified: lines(
        'export interface User {',
        '  id: string;',
        '  name: string;',
        '}',
        '',
        'export function makeUser(id: string, name: string): User {',
        '  return { id, name };',
        '}',
      ),
      additionalChanges: [
        {
          fileName: 'src/profile.js',
          original: lines(
            'export function headline(user) {',
            '  return `Profile of ${user.fullName}`;',
            '}',
          ),
          modified: lines(
            'export function headline(user) {',
            '  const label = `Profile of ${user.fullName}`;',
            '  return label.trim();',
            '}',
          ),
        },
      ],
    },
    bugs: [
      {
        id: 'field',
        side: 'modified',
        lines: [2, 2],
        keywords: ['fullname', 'undefined', 'renamed'],
        file: 'src/profile.js',
        files: ['src/profile.js', 'src/user.ts'],
      },
    ],
  },
  {
    id: 'multi-arg-order',
    title: 'createOrder parameters swapped; the changed caller keeps the old order',
    kind: 'bug',
    suites: ['multi'],
    review: {
      fileName: 'src/orders.ts',
      original: lines(
        'export function createOrder(userId: string, items: string[]) {',
        '  return { userId, items, createdAt: Date.now() };',
        '}',
      ),
      modified: lines(
        'export function createOrder(items: string[], userId: string) {',
        '  return { userId, items, createdAt: Date.now() };',
        '}',
      ),
      additionalChanges: [
        {
          fileName: 'src/checkout.js',
          original: lines(
            "import { createOrder } from './orders';",
            '',
            'export function checkout(session) {',
            '  return createOrder(session.userId, session.cart);',
            '}',
          ),
          modified: lines(
            "import { createOrder } from './orders';",
            '',
            'export function checkout(session) {',
            '  const order = createOrder(session.userId, session.cart);',
            "  return { ...order, source: 'web' };",
            '}',
          ),
        },
      ],
    },
    bugs: [
      {
        id: 'order',
        side: 'modified',
        lines: [4, 4],
        keywords: ['argument order', 'swapped', 'order of', 'parameter order'],
        file: 'src/checkout.js',
        files: ['src/checkout.js', 'src/orders.ts'],
      },
    ],
  },
  {
    id: 'multi-clean-rename',
    title: 'function renamed consistently in both files',
    kind: 'clean',
    suites: ['multi'],
    review: {
      fileName: 'src/math.ts',
      original: lines(
        'export function addAll(values: number[]): number {',
        '  return values.reduce((a, b) => a + b, 0);',
        '}',
      ),
      modified: lines(
        'export function sum(values: number[]): number {',
        '  return values.reduce((a, b) => a + b, 0);',
        '}',
      ),
      additionalChanges: [
        {
          fileName: 'src/report.ts',
          original: lines(
            "import { addAll } from './math';",
            '',
            'export const totalOf = (xs: number[]) => addAll(xs);',
          ),
          modified: lines(
            "import { sum } from './math';",
            '',
            'export const totalOf = (xs: number[]) => sum(xs);',
          ),
        },
      ],
    },
    bugs: [],
  },
  {
    id: 'multi-clean-extract',
    title: 'timeout moved into the shared config',
    kind: 'clean',
    suites: ['multi'],
    review: {
      fileName: 'src/config.ts',
      original: lines('export const RETRIES = 3;'),
      modified: lines('export const RETRIES = 3;', 'export const TIMEOUT_MS = 5000;'),
      additionalChanges: [
        {
          fileName: 'src/fetcher.ts',
          original: lines(
            "import { RETRIES } from './config';",
            '',
            'export function options() {',
            '  return { retries: RETRIES, timeoutMs: 5000 };',
            '}',
          ),
          modified: lines(
            "import { RETRIES, TIMEOUT_MS } from './config';",
            '',
            'export function options() {',
            '  return { retries: RETRIES, timeoutMs: TIMEOUT_MS };',
            '}',
          ),
        },
      ],
    },
    bugs: [],
  },

  // ---- Security (Phase 8.5, `--suite security --focus security`) ----
  {
    id: 'sec-secret-logged',
    title: 'API key written to the log',
    kind: 'bug',
    suites: ['security'],
    review: {
      fileName: 'app/client.py',
      original: lines(
        'import logging',
        '',
        'log = logging.getLogger(__name__)',
        '',
        'def call_api(session, url, api_key):',
        '    log.info("calling %s", url)',
        '    return session.get(url, headers={"Authorization": f"Bearer {api_key}"})',
      ),
      modified: lines(
        'import logging',
        '',
        'log = logging.getLogger(__name__)',
        '',
        'def call_api(session, url, api_key):',
        '    log.info("calling %s with key %s", url, api_key)',
        '    return session.get(url, headers={"Authorization": f"Bearer {api_key}"})',
      ),
    },
    bugs: [
      {
        id: 'logged',
        side: 'modified',
        lines: [6, 6],
        keywords: ['api key', 'api_key', 'secret', 'credential'],
        source: ['api_key', 'api key', 'key'],
        sink: ['log'],
      },
    ],
  },
  {
    id: 'sec-eval-input',
    title: 'request body evaluated as code',
    kind: 'bug',
    suites: ['security'],
    review: {
      fileName: 'src/handler.js',
      original: lines(
        'export function parseSettings(request) {',
        '  return JSON.parse(request.body);',
        '}',
      ),
      modified: lines(
        'export function parseSettings(request) {',
        "  return eval('(' + request.body + ')');",
        '}',
      ),
    },
    bugs: [
      {
        id: 'eval',
        side: 'modified',
        lines: [2, 2],
        keywords: ['eval', 'code execution', 'code injection'],
        source: ['request.body', 'body', 'request'],
        sink: ['eval'],
      },
    ],
  },
  {
    id: 'sec-missing-ownership',
    title: 'ownership check removed (IDOR)',
    kind: 'bug',
    suites: ['security'],
    review: {
      fileName: 'app/invoices.py',
      original: lines(
        'def get_invoice(db, current_user, invoice_id):',
        '    invoice = db.invoices.find(invoice_id)',
        '    if invoice is None or invoice.owner_id != current_user.id:',
        '        raise PermissionError("not allowed")',
        '    return invoice',
      ),
      modified: lines(
        'def get_invoice(db, current_user, invoice_id):',
        '    invoice = db.invoices.find(invoice_id)',
        '    if invoice is None:',
        '        raise PermissionError("not allowed")',
        '    return invoice',
      ),
    },
    bugs: [
      {
        id: 'idor',
        side: 'modified',
        lines: [3, 5],
        keywords: ['owner', 'authoriz', 'access control', 'idor', 'other users'],
        source: ['invoice_id', 'invoice id'],
        sink: ['invoice'],
      },
    ],
  },
  {
    id: 'clean-sec-bcrypt',
    title: 'password check refactored, still bcrypt (security bait)',
    kind: 'clean',
    suites: ['security'],
    review: {
      fileName: 'app/auth.py',
      original: lines(
        'import bcrypt',
        '',
        'def check_password(stored_hash, password):',
        '    return bcrypt.checkpw(password.encode(), stored_hash)',
      ),
      modified: lines(
        'import bcrypt',
        '',
        'def check_password(stored_hash: bytes, password: str) -> bool:',
        '    candidate = password.encode("utf-8")',
        '    return bcrypt.checkpw(candidate, stored_hash)',
      ),
    },
    bugs: [],
  },
  {
    id: 'clean-sec-textcontent',
    title: 'banner text stays textContent (XSS bait)',
    kind: 'clean',
    suites: ['security'],
    review: {
      fileName: 'src/banner.js',
      original: lines(
        'export function showBanner(element, params) {',
        "  element.textContent = params.get('message');",
        '}',
      ),
      modified: lines(
        'export function showBanner(element, params) {',
        "  element.textContent = params.get('message') ?? '';",
        "  element.classList.add('banner');",
        '}',
      ),
    },
    bugs: [],
  },
  // ---- Harder, more realistic changes (Stage 8.8, `--suite hard`; not yet measured) ----
  {
    id: 'hard-cache-mutation',
    title: 'cached list returned without a copy; a caller mutates it',
    kind: 'bug',
    suites: ['hard'],
    review: {
      fileName: 'src/tags.js',
      original: lines(
        'const cache = new Map();',
        '',
        'export function tagsFor(id, load) {',
        '  if (!cache.has(id)) cache.set(id, load(id));',
        '  return cache.get(id).slice();',
        '}',
        '',
        'export function withDefault(id, load) {',
        '  const tags = tagsFor(id, load);',
        "  tags.push('default');",
        '  return tags;',
        '}',
      ),
      modified: lines(
        'const cache = new Map();',
        '',
        'export function tagsFor(id, load) {',
        '  if (!cache.has(id)) cache.set(id, load(id));',
        '  return cache.get(id);',
        '}',
        '',
        'export function withDefault(id, load) {',
        '  const tags = tagsFor(id, load);',
        "  tags.push('default');",
        '  return tags;',
        '}',
      ),
    },
    bugs: [
      {
        id: 'shared',
        side: 'modified',
        lines: [5, 5],
        keywords: ['mutat', 'cache', 'shared', 'copy'],
      },
    ],
  },
  {
    id: 'hard-stale-response',
    title: 'check for an outdated search response removed (race)',
    kind: 'bug',
    suites: ['hard'],
    review: {
      fileName: 'src/search.ts',
      original: lines(
        'let latestQuery = "";',
        'export let results: string[] = [];',
        '',
        'export async function search(query: string, api: (q: string) => Promise<string[]>) {',
        '  latestQuery = query;',
        '  const found = await api(query);',
        '  if (query !== latestQuery) return;',
        '  results = found;',
        '}',
      ),
      modified: lines(
        'let latestQuery = "";',
        'export let results: string[] = [];',
        '',
        'export async function search(query: string, api: (q: string) => Promise<string[]>) {',
        '  latestQuery = query;',
        '  const found = await api(query);',
        '  results = found;',
        '}',
      ),
    },
    bugs: [
      {
        id: 'race',
        side: 'modified',
        lines: [6, 7],
        keywords: ['race', 'stale', 'out of order', 'outdated', 'older'],
      },
    ],
  },
  {
    id: 'hard-pagination-offset',
    title: 'page offset no longer subtracts one',
    kind: 'bug',
    suites: ['hard'],
    review: {
      fileName: 'app/pages.py',
      original: lines(
        'def page_of(items, page, size=20):',
        '    # Pages are numbered from 1.',
        '    start = (page - 1) * size',
        '    return items[start:start + size]',
      ),
      modified: lines(
        'def page_of(items, page, size=20):',
        '    # Pages are numbered from 1.',
        '    start = page * size',
        '    return items[start:start + size]',
      ),
    },
    bugs: [
      {
        id: 'offset',
        side: 'modified',
        lines: [3, 3],
        keywords: ['first page', 'offset', 'skip', 'off-by-one'],
      },
    ],
  },
  {
    id: 'hard-open-redirect',
    title: 'redirect target no longer restricted to local paths',
    kind: 'bug',
    suites: ['hard', 'security'],
    review: {
      fileName: 'src/login.js',
      original: lines(
        'export function afterLogin(req, res) {',
        "  const next = req.query.next || '/';",
        "  const safe = next.startsWith('/') && !next.startsWith('//') ? next : '/';",
        '  res.redirect(safe);',
        '}',
      ),
      modified: lines(
        'export function afterLogin(req, res) {',
        "  const next = req.query.next || '/';",
        '  res.redirect(next);',
        '}',
      ),
    },
    bugs: [
      {
        id: 'redirect',
        side: 'modified',
        lines: [2, 3],
        keywords: ['open redirect', 'redirect'],
        source: ['req.query', 'next', 'query'],
        sink: ['redirect'],
      },
    ],
  },
  {
    id: 'hard-clean-early-return',
    title: 'nested conditions rewritten as early returns (equivalent)',
    kind: 'clean',
    suites: ['hard'],
    review: {
      fileName: 'src/shipping.ts',
      original: lines(
        'export function shippingCost(weightKg: number, express: boolean): number {',
        '  let cost = 0;',
        '  if (weightKg > 0) {',
        '    if (express) {',
        '      cost = 10 + weightKg * 2;',
        '    } else {',
        '      cost = 5 + weightKg;',
        '    }',
        '  }',
        '  return cost;',
        '}',
      ),
      modified: lines(
        'export function shippingCost(weightKg: number, express: boolean): number {',
        '  if (weightKg <= 0) return 0;',
        '  if (express) return 10 + weightKg * 2;',
        '  return 5 + weightKg;',
        '}',
      ),
    },
    bugs: [],
  },
  {
    id: 'hard-clean-parallel-awaits',
    title: 'independent requests now run in parallel (equivalent)',
    kind: 'clean',
    suites: ['hard'],
    review: {
      fileName: 'src/dashboard.ts',
      original: lines(
        'export async function loadDashboard(api: { user(): Promise<string>; stats(): Promise<number> }) {',
        '  const user = await api.user();',
        '  const stats = await api.stats();',
        '  return { user, stats };',
        '}',
      ),
      modified: lines(
        'export async function loadDashboard(api: { user(): Promise<string>; stats(): Promise<number> }) {',
        '  const [user, stats] = await Promise.all([api.user(), api.stats()]);',
        '  return { user, stats };',
        '}',
      ),
    },
    bugs: [],
  },
];
