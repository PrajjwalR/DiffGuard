import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { interceptApi, reviewResult } from './fixtures.js';

/**
 * Large-repository measurements (Stage 4.5). Not part of `pnpm e2e`; run with
 * `pnpm e2e:perf`. Timings are recorded as test annotations and printed; the
 * assertions are generous ceilings that catch regressions, not benchmarks.
 */
test.describe.configure({ mode: 'serial', timeout: 420_000 });

const FOLDERS = 100;
const FILES_PER_FOLDER = 100;
const DEPENDENCY_FILES = 5_000;

let base: string;
let root: string;

test.beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'acr-perf-'));
  root = join(base, 'big');
  for (let f = 0; f < FOLDERS; f++) {
    const dir = join(root, 'src', `mod${f}`);
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < FILES_PER_FOLDER; i++) {
      const imports = [
        `import { util } from '../../src/shared/util';`,
        i > 0 ? `import { f${i - 1} } from './file${i - 1}';` : '',
        f > 0 && i === 0 ? `import { f99 } from '../mod${f - 1}/file99';` : '',
      ];
      const body = `export const f${i} = (n: number) => util(n) + ${i};\n`.repeat(8);
      writeFileSync(join(dir, `file${i}.ts`), `${imports.join('\n')}\n${body}`);
    }
    writeFileSync(
      join(dir, 'file0.test.ts'),
      `import { f0 } from './file0';\ntest('f0', () => f0(1));\n`,
    );
  }
  mkdirSync(join(root, 'src', 'shared'), { recursive: true });
  writeFileSync(join(root, 'src', 'shared', 'util.ts'), 'export const util = (n: number) => n;\n');
  const deps = join(root, 'node_modules', 'big-dep');
  mkdirSync(deps, { recursive: true });
  for (let i = 0; i < DEPENDENCY_FILES; i++)
    writeFileSync(join(deps, `m${i}.js`), 'module.exports = 1;\n');
  // A Git repository with the project committed and one uncommitted change (Phase 6).
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Perf', '-c', 'user.email=perf@example.com', ...args], {
      cwd: root,
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'Big project');
  git('gc', '-q');
  writeFileSync(join(root, 'src', 'mod7', 'file7.ts'), 'export const f7 = 7;\n');
});

test.afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

const timed = async (label: string, action: () => Promise<unknown>) => {
  const start = performance.now();
  await action();
  const ms = Math.round(performance.now() - start);
  test.info().annotations.push({ type: 'timing', description: `${label}: ${ms} ms` });
  console.log(`[${test.info().project.name}] ${label}: ${ms} ms`);
  return ms;
};

test('@perf scans 10,000 files and suggests, maps, and reviews responsively', async ({ page }) => {
  const api = await interceptApi(page, [reviewResult()]);
  await page.goto('/app');
  const changed = `import { util } from '../../src/shared/util';\nimport { f49 } from './file49';\nexport const f50 = (n: number) => util(n) + 50;\n`;
  await page.getByLabel('Original (version A)').fill(changed);
  await page.getByLabel('Modified (version B)').fill(changed.replace('+ 50', '+ 51'));
  await page.getByLabel(/File name/).fill('src/mod50/file50.ts');
  await page.getByRole('button', { name: 'Project folder (preview)' }).click();

  const input = page.getByLabel('Choose a project folder');
  const scanMs = await timed('select + scan (incl. browser listing)', async () => {
    await input.setInputFiles(root);
    await expect(page.getByLabel('Folder scan result')).toBeVisible({ timeout: 180_000 });
  });
  await expect(page.getByLabel('Folder scan result')).toContainText('10,101 files can be analyzed');
  const suggestions = page.getByRole('list', { name: 'Suggested related files' });
  await expect(suggestions).toBeVisible();
  const map = page.getByRole('region', { name: 'Repository map' });
  await expect(map).toContainText('Lists');

  const util = page.getByRole('checkbox', { name: 'src/shared/util.ts' });
  const toggleMs = await timed('toggle a suggestion', async () => {
    await util.click();
    await expect(util).not.toBeChecked();
  });

  const editMs = await timed('edit Version B (suggestions and map follow)', async () => {
    await page.getByLabel('Modified (version B)').fill(changed.replace('file49', 'file48'));
    await expect(page.getByRole('checkbox', { name: 'src/mod50/file48.ts' })).toBeVisible();
  });

  await page.getByRole('button', { name: /^Add \d+ files? to the review$/ }).click();
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Comparison result' })).toBeVisible();
  // Timed inside the page: Playwright's own pre-click waiting differs by engine.
  await page.evaluate(() => {
    const marks: Record<string, number> = {};
    (window as unknown as { marks: Record<string, number> }).marks = marks;
    document.addEventListener('click', () => (marks.click = performance.now()), {
      capture: true,
      once: true,
    });
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (typeof input === 'string' && input.endsWith('/api/review')) {
        marks.fetch = performance.now();
      }
      return original(input, init);
    };
  });
  await page
    .getByRole('region', { name: 'AI review' })
    .getByRole('button', { name: 'Review with AI' })
    .click();
  await expect.poll(() => api.reviews.length, { intervals: [10] }).toBe(1);
  const reviewMs = await page.evaluate(() => {
    const { click = 0, fetch = 0 } = (window as unknown as { marks: Record<string, number> }).marks;
    return Math.round(fetch - click);
  });
  test
    .info()
    .annotations.push({ type: 'timing', description: `click to review request: ${reviewMs} ms` });
  console.log(`[${test.info().project.name}] click to review request (in page): ${reviewMs} ms`);
  const body = api.reviews[0];
  const mapEntries = body?.repository?.entries.length ?? 0;
  test.info().annotations.push({ type: 'map', description: `${mapEntries} map entries` });
  expect(body?.mode).toBe('repository');
  expect(mapEntries).toBeGreaterThan(0);
  expect(api.sentText()).not.toContain('module.exports');

  // Git (Chromium and Firefox; Playwright's WebKit does not deliver .git to a folder input).
  if (test.info().project.name !== 'webkit') {
    const gitPanel = page.getByRole('region', { name: 'Git history' });
    const gitOpenMs = await timed('read Git history (refs + 20 commits)', async () => {
      await gitPanel.getByRole('button', { name: 'Read Git history' }).click();
      await expect(gitPanel).toContainText('On main', { timeout: 60_000 });
    });
    const gitStatusMs = await timed(
      'uncommitted changes vs HEAD (hashes 10,101 files)',
      async () => {
        await gitPanel.getByRole('button', { name: 'Show changed files' }).click();
        await expect(gitPanel.getByRole('status')).toContainText('1 changed file', {
          timeout: 120_000,
        });
      },
    );
    const gitLoadMs = await timed('load one file from Git into Step 1', async () => {
      await gitPanel.getByRole('button', { name: 'Load src/mod7/file7.ts into Step 1' }).click();
      await expect(page.getByLabel(/File name/)).toHaveValue('src/mod7/file7.ts');
    });
    expect(gitOpenMs).toBeLessThan(60_000);
    expect(gitStatusMs).toBeLessThan(120_000);
    expect(gitLoadMs).toBeLessThan(10_000);
  }

  expect(scanMs).toBeLessThan(120_000);
  expect(toggleMs).toBeLessThan(1_500);
  expect(editMs).toBeLessThan(3_000);
  expect(reviewMs).toBeLessThan(3_000);
});
