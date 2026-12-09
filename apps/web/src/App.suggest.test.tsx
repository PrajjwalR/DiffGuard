import type { DirectoryHandleLike, FileHandleLike } from '@ai-code-reviewer/repo-scan';
import type { DiffResult, ReviewResult } from '@ai-code-reviewer/shared';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { FolderScanner } from './repo/scan-protocol';

// The scan worker runs on the main thread in tests; the logic is the same package.
vi.mock('./repo/worker-scanner', async () => {
  const { fromDirectoryHandle, scanFolder } = await import('@ai-code-reviewer/repo-scan');
  const workerScanner: FolderScanner = {
    scan(source, onProgress) {
      const controller = new AbortController();
      if (source.kind !== 'handle') throw new Error('tests use handles');
      const session = scanFolder(fromDirectoryHandle(source.handle), {
        signal: controller.signal,
        onProgress,
      });
      return {
        result: session.then((scanned) => scanned.result),
        read: async (paths) => {
          const scanned = await session;
          return Promise.all(paths.map((path) => scanned.readFile(path)));
        },
        // Not a Git repository (Git is covered by App.git.test.tsx).
        git: () => Promise.resolve({ kind: 'none' } as never),
        cancel: () => {
          controller.abort();
        },
      };
    },
  };
  return { workerScanner };
});

type Tree = { [name: string]: string | Tree };

const PRIVATE_KEY = ['-----BEGIN ', 'RSA PRIVATE', ' KEY-----\nabc'].join('');

const CART_A = "import { price } from './price';\nexport const total = () => price(1);\n";
const CART_B =
  "import { price } from './price';\nimport { tax } from './tax';\nexport const total = () => price(1) + tax(1);\n";

const SHOP: Tree = {
  src: {
    'cart.ts': CART_A,
    'price.ts': "import { round } from './round';\nexport const price = (n: number) => round(n);\n",
    'round.ts': 'export const round = (n: number) => Math.round(n);\n',
    'tax.ts': 'export const tax = (n: number) => n * 0.2;\n',
    'checkout.ts': "import { total } from './cart';\nexport const checkout = () => total();\n",
    'cart.test.ts': "import { total } from './cart';\ntest('total', () => total());\n",
    'session.ts': `import { total } from './cart';\nconst password = "hunter2hunter2";\n`,
    'deploy.ts': `import { total } from './cart';\nexport const key = \`${PRIVATE_KEY}\`;\n`,
    'log.ts': "import { total } from '@/cart';\nexport const log = total;\n",
    'unrelated.ts': 'export const nothing = 0;\n',
  },
  tests: { 'cart.test.ts': "test('cart by name only', () => undefined);\n" },
};

/** A directory handle over a mutable tree; `edit` changes a file after the scan. */
function fakeFolder(name: string, tree: Tree) {
  const modified = new Map<string, string>();
  const handle = (dirName: string, node: Tree, prefix: string): DirectoryHandleLike => ({
    kind: 'directory',
    name: dirName,
    async *values() {
      for (const [child, value] of Object.entries(node)) {
        const path = prefix ? `${prefix}/${child}` : child;
        await Promise.resolve();
        if (typeof value === 'string') {
          const file: FileHandleLike = {
            kind: 'file',
            name: child,
            getFile: () => {
              const text = modified.get(path) ?? value;
              const bytes = new TextEncoder().encode(text);
              return Promise.resolve({
                size: bytes.byteLength,
                lastModified: modified.has(path) ? 2 : 1,
                arrayBuffer: () => Promise.resolve(bytes.buffer),
              });
            },
          };
          yield file;
        } else yield handle(child, value, path);
      }
    },
  });
  return {
    root: handle(name, tree, ''),
    edit: (path: string, text: string) => {
      modified.set(path, text);
    },
  };
}

const DIFF: DiffResult = {
  fileName: 'src/cart.ts',
  language: 'typescript',
  hasChanges: true,
  minimal: true,
  contextLines: 3,
  original: { lineCount: 2, lineEnding: 'lf', endsWithNewline: true },
  modified: { lineCount: 3, lineEnding: 'lf', endsWithNewline: true },
  stats: { additions: 1, deletions: 0, hunks: 1 },
  hunks: [
    {
      oldStart: 1,
      oldLines: 1,
      newStart: 1,
      newLines: 2,
      lines: [
        {
          type: 'context',
          content: "import { price } from './price';",
          oldLineNumber: 1,
          newLineNumber: 1,
        },
        {
          type: 'added',
          content: "import { tax } from './tax';",
          oldLineNumber: null,
          newLineNumber: 2,
        },
      ],
    },
  ],
};

const RESULT: ReviewResult = {
  status: 'completed',
  summary: {
    overallAssessment: 'Looks fine.',
    majorRisk: null,
    totalFindings: 0,
    bySeverity: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
    missingContext: [],
    requestedFiles: [],
  },
  findings: [],
  metadata: {
    fileName: 'src/cart.ts',
    language: 'typescript',
    scope: 'with_context',
    repository: null,
    focus: 'general',
    changes: [],
    context: null,
    analysisComplete: true,
    discardedFindings: 0,
    limitations: [],
    provider: 'fake',
    model: 'fake-model',
    promptVersion: 'review-context-v1',
    durationMs: 10,
  },
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
const urlOf = (input: RequestInfo | URL) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

/** Answers the API; successive reviews get successive `reviews` (the last one repeats). */
function mockApi(reviews: readonly ReviewResult[] = [RESULT]) {
  let reviewCount = 0;
  const fetchMock = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
    const url = urlOf(input);
    if (url.endsWith('/api/health')) {
      return Promise.resolve(
        json({
          status: 'ok',
          service: 'api',
          uptimeSeconds: 1,
          timestamp: '2026-01-01T00:00:00.000Z',
        }),
      );
    }
    if (url.endsWith('/api/compare')) return Promise.resolve(json(DIFF));
    if (url.endsWith('/api/review')) {
      const result = reviews[Math.min(reviewCount++, reviews.length - 1)] ?? RESULT;
      return Promise.resolve(json(result));
    }
    return Promise.reject(new Error(`Unexpected request to ${url}`));
  });
  vi.stubGlobal('fetch', fetchMock);
  const paths = () =>
    fetchMock.mock.calls.map(([input]) => new URL(urlOf(input), 'http://x').pathname);
  const bodiesFor = (path: string) =>
    fetchMock.mock.calls
      .filter(([input]) => urlOf(input).endsWith(path))
      .map(([, init]) =>
        typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
      );
  return { paths, bodiesFor };
}

const setup = () => userEvent.setup({ applyAccept: false });
const contextRegion = () => screen.getByRole('region', { name: /Related files/ });
const reviewRegion = () => screen.getByRole('region', { name: 'AI review' });
const suggestions = () => screen.getByRole('list', { name: 'Suggested related files' });
const suggestion = (path: string) =>
  within(suggestions())
    .getAllByTestId('suggestion')
    .find((item) => within(item).queryByRole('checkbox', { name: path })) ??
  (() => {
    throw new Error(`no suggestion ${path}`);
  })();
const suggestedPaths = () =>
  within(suggestions())
    .getAllByRole('checkbox')
    .map((box) => box.getAttribute('aria-label'));
const checkedPaths = () =>
  within(suggestions())
    .getAllByRole('checkbox')
    .filter((box) => (box as HTMLInputElement).checked && !(box as HTMLInputElement).disabled)
    .map((box) => box.getAttribute('aria-label'));
const selectionText = () => screen.getByRole('group', { name: 'Selected files' }).textContent;
const addButton = () => screen.getByRole('button', { name: /to the review$/ });

async function enterCode(user: ReturnType<typeof setup>, fileName: string) {
  await user.click(screen.getByLabelText('Original (version A)'));
  await user.paste(CART_A);
  await user.click(screen.getByLabelText('Modified (version B)'));
  await user.paste(CART_B);
  if (fileName) await user.type(screen.getByLabelText(/File name/), fileName);
}

async function openFolder(user: ReturnType<typeof setup>, tree: Tree = SHOP) {
  const folder = fakeFolder('shop', tree);
  Object.assign(window, { showDirectoryPicker: vi.fn(() => Promise.resolve(folder.root)) });
  await user.click(
    within(contextRegion()).getByRole('button', { name: 'Project folder (preview)' }),
  );
  await user.click(await screen.findByRole('button', { name: 'Select folder' }));
  await screen.findByLabelText('Folder scan result');
  return folder;
}

describe('relevant file suggestions (Stage 4.3)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window, 'showDirectoryPicker');
  });

  it('ranks related files with reasons and preselects only certain, safe ones', async () => {
    const api = mockApi();
    const user = setup();
    render(<App />);
    await enterCode(user, 'src/cart.ts');
    await openFolder(user);

    expect(screen.getByText(/For the changed file/).closest('p')).toHaveTextContent(
      'For the changed file src/cart.ts (matches the file name in Step 1).',
    );
    expect(suggestedPaths()).toEqual([
      'src/price.ts',
      'src/tax.ts',
      'src/cart.test.ts',
      'src/checkout.ts',
      'src/deploy.ts',
      'src/session.ts',
      'src/log.ts',
      'tests/cart.test.ts',
      'src/round.ts',
    ]);
    // Version B's new import counts.
    expect(suggestion('src/tax.ts')).toHaveTextContent('Imported by the changed file (line 2)');
    expect(suggestion('src/cart.test.ts')).toHaveTextContent(
      'Test that imports the changed file (line 1)',
    );
    expect(suggestion('src/round.ts')).toHaveTextContent(
      'Imported by `price.ts`, which the changed file imports',
    );
    expect(suggestion('src/round.ts')).toHaveTextContent('2 steps');
    // Uncertain relationships are labelled and explained.
    expect(suggestion('src/log.ts')).toHaveTextContent('Uncertain');
    expect(suggestion('src/log.ts')).toHaveTextContent(
      /Uncertain: Path alias resolved by guessing/,
    );
    expect(suggestion('tests/cart.test.ts')).toHaveTextContent(
      'Uncertain: Matched by file name only',
    );
    // Blocked files cannot be selected; possible secrets are not preselected.
    expect(within(suggestion('src/deploy.ts')).getByRole('checkbox')).toBeDisabled();
    expect(suggestion('src/deploy.ts')).toHaveTextContent('Blocked: credentials');
    expect(suggestion('src/session.ts')).toHaveTextContent('Possible secret');

    expect(checkedPaths()).toEqual([
      'src/price.ts',
      'src/tax.ts',
      'src/cart.test.ts',
      'src/checkout.ts',
      'src/round.ts',
    ]);
    expect(selectionText()).toMatch(/^5 files selected · 5 \/ 20 files/);
    // The changed file is shown in the tree but cannot be selected.
    await user.click(screen.getByRole('treeitem', { name: /^src/ }));
    const cart = screen.getByRole('treeitem', { name: /^cart\.ts/ });
    expect(cart).toHaveTextContent('Changed file');
    expect(cart).toHaveAttribute('aria-disabled', 'true');
    // Scanning and suggesting never call the API.
    expect(api.paths()).toEqual(['/api/health']);
  });

  it('lets the user override suggestions and adds exactly the chosen files to the review', async () => {
    const api = mockApi();
    const user = setup();
    render(<App />);
    await enterCode(user, 'src/cart.ts');
    await openFolder(user);

    await user.click(within(suggestion('src/checkout.ts')).getByRole('checkbox'));
    await user.click(within(suggestion('src/round.ts')).getByRole('checkbox'));
    await user.click(within(suggestion('src/log.ts')).getByRole('checkbox'));
    expect(checkedPaths()).toEqual([
      'src/price.ts',
      'src/tax.ts',
      'src/cart.test.ts',
      'src/log.ts',
    ]);
    // Choosing a file outside the suggestions in the tree.
    await user.click(screen.getByRole('treeitem', { name: /^src/ }));
    await user.click(screen.getByRole('treeitem', { name: /^unrelated\.ts/ }));
    expect(selectionText()).toMatch(/^5 files selected/);

    await user.click(addButton());
    expect(await screen.findByText(/Added 5 files to the review\./)).toBeInTheDocument();

    const list = within(contextRegion()).getByRole('list', { name: 'Related files' });
    expect(
      within(list)
        .getAllByRole('textbox')
        .map((input) => (input as HTMLInputElement).value),
    ).toEqual(['src/price.ts', 'src/tax.ts', 'src/cart.test.ts', 'src/log.ts', 'src/unrelated.ts']);
    expect(within(list).getAllByText('project folder')).toHaveLength(5);
    // Added files are locked in the tree and the suggestions; the selection is cleared.
    expect(screen.getByRole('treeitem', { name: /^price\.ts/ })).toHaveTextContent('In review');
    expect(screen.getByRole('treeitem', { name: /^price\.ts/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(within(suggestion('src/price.ts')).getByRole('checkbox')).toBeDisabled();
    expect(selectionText()).toMatch(/^0 files selected \+ 5 already in the review · 5 \/ 20 files/);
    expect(
      within(contextRegion()).getByText(/^5 \/ 20 files · [\d,]+ \/ 150,000 characters$/),
    ).toBeInTheDocument();
    // Adding reads locally; nothing was sent.
    expect(api.paths()).toEqual(['/api/health']);

    // The files reach the API only with an explicit review, through the existing context contract.
    await user.click(screen.getByRole('button', { name: 'Compare' }));
    await screen.findByRole('region', { name: 'Comparison result' });
    expect(api.paths()).toEqual(['/api/health', '/api/compare']);
    await user.click(within(reviewRegion()).getByRole('button', { name: 'Review with AI' }));
    await within(reviewRegion()).findByText(/Looks fine/);
    const [body] = api.bodiesFor('/api/review') as {
      context: { path: string; content: string }[];
    }[];
    expect(body?.context.map((file) => file.path)).toEqual([
      'src/price.ts',
      'src/tax.ts',
      'src/cart.test.ts',
      'src/log.ts',
      'src/unrelated.ts',
    ]);
    expect(body?.context[1]?.content).toBe(SHOP.src && (SHOP.src as Tree)['tax.ts']);
  });

  it('keeps possible secrets behind the existing confirmation, and never adds blocked files', async () => {
    mockApi();
    const user = setup();
    render(<App />);
    await enterCode(user, 'src/cart.ts');
    await openFolder(user);
    await user.click(screen.getByRole('button', { name: 'Clear selection' }));
    await user.click(within(suggestion('src/session.ts')).getByRole('checkbox'));
    expect(selectionText()).toMatch(/1 selected file has possible secrets/);
    await user.click(addButton());
    await screen.findByText(/Added 1 file to the review\./);

    await user.click(screen.getByRole('button', { name: 'Compare' }));
    await screen.findByRole('region', { name: 'Comparison result' });
    const review = within(reviewRegion()).getByRole('button', { name: 'Review with AI' });
    expect(review).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /this is not a real secret/ }));
    expect(review).toBeEnabled();
  });

  it('reports files that changed since the scan instead of adding them', async () => {
    mockApi();
    const user = setup();
    render(<App />);
    await enterCode(user, 'src/cart.ts');
    const folder = await openFolder(user);
    folder.edit('src/tax.ts', 'export const tax = (n: number) => n * 0.25;\n');
    await user.click(addButton());
    const status = await screen.findByText(/Added 4 files to the review\./);
    const result = status.closest('[role="status"]');
    expect(result).toHaveTextContent('1 file was not added:');
    expect(result).toHaveTextContent(
      'src/tax.ts: Changed since the scan. Select the folder again to scan the new version',
    );
    // The skipped file stays selected so the user can see it.
    expect(checkedPaths()).toEqual(['src/tax.ts']);
  });

  it('enforces the 20-file and 150,000-character limits together with files already added', async () => {
    mockApi();
    const user = setup();
    const importers = Object.fromEntries(
      Array.from({ length: 24 }, (_, i) => [
        `use${String(i).padStart(2, '0')}.ts`,
        `import { total } from './cart';\n${'// pad\n'.repeat(1000)}`,
      ]),
    );
    render(<App />);
    // One manual file is already in the review.
    await user.click(screen.getByRole('button', { name: 'Paste a file' }));
    await user.type(screen.getByLabelText('File path'), 'notes/manual.ts');
    await user.click(screen.getByLabelText('File content'));
    await user.paste('export const manual = 1;\n');
    await user.click(screen.getByRole('button', { name: 'Add pasted file' }));
    await enterCode(user, 'cart.ts');
    await openFolder(user, { 'cart.ts': CART_A, ...importers });

    // 24 importers of ~7,000 characters: only what fits next to the manual file is preselected.
    expect(selectionText()).toMatch(
      /^19 files selected \+ 1 already in the review · 20 \/ 20 files/,
    );
    expect(addButton()).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Select all 24' }));
    expect(selectionText()).toMatch(/A review can include at most 20 related files\. Deselect 5\./);
    expect(selectionText()).toMatch(/may total at most 150,000 characters/);
    expect(addButton()).toBeDisabled();
  });

  it('asks which file changed when the name is missing or ambiguous, and can switch back', async () => {
    const api = mockApi();
    const user = setup();
    render(<App />);
    await openFolder(user);

    expect(
      screen.getByText(/needs to know which file in this folder is the changed file/),
    ).toBeInTheDocument();
    await user.type(
      screen.getByRole('searchbox', { name: 'Find the changed file in this folder' }),
      'price',
    );
    await user.click(screen.getByRole('button', { name: 'src/price.ts' }));
    expect(screen.getByText(/For the changed file/).closest('p')).toHaveTextContent(
      'src/price.ts (chosen by you)',
    );
    expect(suggestedPaths()).toContain('src/round.ts');
    expect(checkedPaths()).toEqual([
      'src/round.ts',
      'src/cart.ts',
      'src/cart.test.ts',
      'src/checkout.ts',
    ]);

    // An unchanged automatic selection follows a new changed file; a changed one is kept.
    const choose = async (query: string, path: string) => {
      await user.click(screen.getByRole('button', { name: 'Change file' }));
      await user.type(
        screen.getByRole('searchbox', { name: 'Find the changed file in this folder' }),
        query,
      );
      await user.click(screen.getByRole('button', { name: path }));
    };
    await choose('round', 'src/round.ts');
    expect(checkedPaths()).toEqual(['src/price.ts', 'src/cart.ts']);
    await user.click(within(suggestion('src/cart.ts')).getByRole('checkbox'));
    await choose('checkout', 'src/checkout.ts');
    expect(suggestedPaths()).toContain('src/cart.ts');
    expect(checkedPaths()).toEqual(['src/price.ts']);

    // A name matching several files asks the user to choose among them.
    await user.click(screen.getByRole('button', { name: 'Use the Step 1 file name' }));
    await user.type(screen.getByLabelText(/File name/), 'cart.test.ts');
    expect(screen.getByText(/Several files in this folder match/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'src/cart.test.ts' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'tests/cart.test.ts' })).toBeInTheDocument();
    expect(api.paths()).toEqual(['/api/health']);
  });

  it('follows edits to Version B (a removed import is still suggested, with the reason)', async () => {
    mockApi();
    const user = setup();
    render(<App />);
    await enterCode(user, 'src/cart.ts');
    await openFolder(user);
    const modified = screen.getByLabelText('Modified (version B)');
    await user.clear(modified);
    await user.click(modified);
    await user.paste("import { tax } from './tax';\nexport const total = () => tax(1);\n");
    expect(
      await within(suggestion('src/price.ts')).findByText(/the change removed this import/),
    ).toBeInTheDocument();
  });

  it('does not offer to add a file that is already in the review manually', async () => {
    mockApi();
    const user = setup();
    render(<App />);
    await user.click(screen.getByRole('button', { name: 'Paste a file' }));
    await user.type(screen.getByLabelText('File path'), 'src/price.ts');
    await user.click(screen.getByLabelText('File content'));
    await user.paste('export const price = 1;\n');
    await user.click(screen.getByRole('button', { name: 'Add pasted file' }));
    await enterCode(user, 'src/cart.ts');
    await openFolder(user);
    expect(suggestion('src/price.ts')).toHaveTextContent('In review');
    expect(within(suggestion('src/price.ts')).getByRole('checkbox')).toBeDisabled();
    expect(checkedPaths()).not.toContain('src/price.ts');
  });
});

const REPO_RESULT: ReviewResult = {
  ...RESULT,
  summary: {
    ...RESULT.summary,
    overallAssessment: 'Adds tax to the total.',
    missingContext: ['Whether checkout.ts expects the total without tax.'],
    requestedFiles: [
      { path: 'src/checkout.ts', reason: 'Whether checkout expects the total without tax.' },
    ],
  },
  metadata: {
    ...RESULT.metadata,
    scope: 'repository',
    promptVersion: 'review-repo-v1',
    repository: {
      changedPath: 'src/cart.ts',
      entries: 9,
      shownEntries: 0,
      omittedEntries: 0,
      chars: 500,
    },
  },
};

interface SentRequest {
  mode?: string;
  repository?: { changedPath: string; entries: { path: string; availability: string }[] };
  context?: { path: string; content: string }[];
}

const mapCard = () => screen.getByRole('region', { name: 'Repository map' });

async function compareAndReview(user: ReturnType<typeof setup>) {
  await user.click(screen.getByRole('button', { name: 'Compare' }));
  await screen.findByRole('region', { name: 'Comparison result' });
  await user.click(within(reviewRegion()).getByRole('button', { name: 'Review with AI' }));
}

describe('repository mode (Stage 4.4)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window, 'showDirectoryPicker');
  });

  it('sends a map of related paths, never contents, and shows exactly what is sent', async () => {
    const api = mockApi();
    const user = setup();
    render(<App />);
    await enterCode(user, 'src/cart.ts');
    await openFolder(user);

    expect(mapCard()).toHaveTextContent(
      'Lists 9 related files by path, with how each relates to the changed file',
    );
    expect(within(mapCard()).getByRole('checkbox', { name: 'Send with the review' })).toBeChecked();
    await user.click(within(mapCard()).getByText('Show exactly what is sent'));
    const preview = within(mapCard()).getByLabelText('Repository map text');
    expect(preview.textContent).toMatch(/^Changed file in the project folder: src\/cart\.ts\n/);
    expect(preview).toHaveTextContent(
      'src/deploy.ts (source): imports the changed file [cannot be sent: contains credentials]',
    );
    expect(preview).toHaveTextContent('src/log.ts (source): imports the changed file (uncertain)');
    expect(preview).toHaveTextContent('src/round.ts (source): imported by src/price.ts');
    // Unrelated files are not listed.
    expect(preview).not.toHaveTextContent('unrelated.ts');
    expect(api.paths()).toEqual(['/api/health']);

    await compareAndReview(user);
    await within(reviewRegion()).findByText(/Looks fine/);
    const [body] = api.bodiesFor('/api/review') as SentRequest[];
    expect(body?.mode).toBe('repository');
    expect(body?.repository?.changedPath).toBe('src/cart.ts');
    expect(body?.repository?.entries.map((entry) => entry.path)).toHaveLength(9);
    // The map carries no file contents (the possible secret in session.ts stays local).
    expect(JSON.stringify(body?.repository)).not.toContain('hunter2');
    // Files are sent only when added: none were added here.
    expect(body?.context).toBeUndefined();
  });

  it('lists the map in the ready state, and can be turned off', async () => {
    const api = mockApi();
    const user = setup();
    render(<App />);
    await enterCode(user, 'src/cart.ts');
    await openFolder(user);
    await user.click(screen.getByRole('button', { name: 'Compare' }));
    await screen.findByRole('region', { name: 'Comparison result' });
    expect(
      within(reviewRegion()).getByText(/Repository map: 9 paths, no contents/),
    ).toBeInTheDocument();

    await user.click(within(mapCard()).getByRole('checkbox', { name: 'Send with the review' }));
    expect(mapCard()).toHaveTextContent('Off. The AI sees only the changed file');
    expect(within(reviewRegion()).queryByText(/Repository map:/)).not.toBeInTheDocument();
    await user.click(within(reviewRegion()).getByRole('button', { name: 'Review with AI' }));
    await within(reviewRegion()).findByText(/Looks fine/);
    const [body] = api.bodiesFor('/api/review') as SentRequest[];
    expect(body?.mode).toBeUndefined();
    expect(body?.repository).toBeUndefined();
  });

  it('adds the files the AI asked for from the folder and reviews again, on one click', async () => {
    const api = mockApi([REPO_RESULT, RESULT]);
    const user = setup();
    render(<App />);
    await enterCode(user, 'src/cart.ts');
    await openFolder(user);
    await compareAndReview(user);

    await within(reviewRegion()).findByText('Files the AI asked to see');
    expect(
      within(reviewRegion()).getByText(/Whether checkout expects the total without tax\./, {
        selector: 'li',
      }),
    ).toHaveTextContent('src/checkout.ts');
    await user.click(
      within(reviewRegion()).getByRole('button', { name: 'Add this file and review again' }),
    );
    await within(reviewRegion()).findByText(/Looks fine/);

    const bodies = api.bodiesFor('/api/review') as SentRequest[];
    expect(bodies).toHaveLength(2);
    expect(bodies[1]?.context?.map((file) => file.path)).toEqual(['src/checkout.ts']);
    expect(bodies[1]?.context?.[0]?.content).toBe((SHOP.src as Tree)['checkout.ts']);
    expect(bodies[1]?.mode).toBe('repository');
    // The file joined Related files like any other added file.
    expect(within(contextRegion()).getByText('project folder')).toBeInTheDocument();
  });

  it('adds a requested file with a possible secret but waits for the confirmation', async () => {
    const api = mockApi([
      {
        ...REPO_RESULT,
        summary: {
          ...REPO_RESULT.summary,
          requestedFiles: [{ path: 'src/session.ts', reason: 'How the session uses the total.' }],
        },
      },
    ]);
    const user = setup();
    render(<App />);
    await enterCode(user, 'src/cart.ts');
    await openFolder(user);
    await compareAndReview(user);
    await user.click(
      await within(reviewRegion()).findByRole('button', { name: 'Add this file and review again' }),
    );
    expect(
      await screen.findByText(/Files added\. Confirm or fix the related files/),
    ).toBeInTheDocument();
    expect(api.bodiesFor('/api/review')).toHaveLength(1);
    expect(screen.getByRole('checkbox', { name: /this is not a real secret/ })).not.toBeChecked();
  });

  it('cannot add requested files after the folder is cleared', async () => {
    mockApi([REPO_RESULT]);
    const user = setup();
    render(<App />);
    await enterCode(user, 'src/cart.ts');
    await openFolder(user);
    await compareAndReview(user);
    await within(reviewRegion()).findByText('Files the AI asked to see');
    await user.click(screen.getByRole('button', { name: 'Clear folder' }));
    expect(
      within(reviewRegion()).getByRole('button', { name: 'Add this file and review again' }),
    ).toBeDisabled();
    expect(
      within(reviewRegion()).getByText(/The project folder is no longer selected/),
    ).toBeInTheDocument();
  });
});
