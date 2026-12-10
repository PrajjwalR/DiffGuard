import { expect, test } from '@playwright/test';

/**
 * Phase 5 in real browsers: a review finding is investigated on click. Both the
 * review and the investigation are answered inside the browser (no AI call).
 */
const ORIGINAL = 'function total(items) {\n  return items.reduce((s, i) => s + i.price, 0);\n}\n';
const MODIFIED = 'function total(items) {\n  return items.reduce((s, i) => s + i.price);\n}\n';

const FINDING = {
  id: 'F1',
  title: 'reduce without initial value throws on empty arrays',
  severity: 'high',
  category: 'edge_case',
  summary: 'Empty carts now crash.',
  explanation: 'The initial value 0 was removed.',
  whyIncorrect: 'reduce on [] without an initial value throws.',
  trigger: 'total([])',
  impact: 'Checkout crashes for empty carts.',
  fileName: 'total.js',
  location: { precision: 'exact', side: 'modified', startLine: 2, endLine: 2 },
  evidence: 'return items.reduce((s, i) => s + i.price);',
  evidenceVerified: true,
  remediation: 'Restore the initial value 0.',
  confidence: 'high',
  origin: 'changed_file',
  related: [],
};

const REVIEW = {
  status: 'completed',
  summary: {
    overallAssessment: 'Removes the reduce initial value (answered by the test).',
    majorRisk: 'Empty carts crash checkout.',
    totalFindings: 1,
    bySeverity: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
    missingContext: [],
    requestedFiles: [],
  },
  findings: [FINDING],
  metadata: {
    fileName: 'total.js',
    language: 'javascript',
    scope: 'diff_only',
    context: null,
    repository: null,
    analysisComplete: true,
    discardedFindings: 0,
    limitations: ['Answered by the end-to-end test.'],
    provider: 'e2e',
    model: 'e2e-stub',
    promptVersion: 'review-v1',
    durationMs: 1,
  },
};

const INVESTIGATION = {
  findingId: 'F1',
  verdict: 'inconclusive',
  summary: 'Line 2 calls reduce without an initial value; Version A passed 0.',
  evidence: [
    {
      fileName: 'total.js',
      location: { precision: 'exact', side: 'modified', startLine: 2, endLine: 2 },
      quote: 'return items.reduce((s, i) => s + i.price);',
      evidenceVerified: true,
      supports: 'finding',
      explanation: 'No initial value is passed, so [] throws.',
    },
    {
      fileName: 'total.js',
      location: { precision: 'exact', side: 'original', startLine: 2, endLine: 2 },
      quote: 'return items.reduce((s, i) => s + i.price, 0);',
      evidenceVerified: true,
      supports: 'finding',
      explanation: 'Version A passed 0, so the change introduced it.',
    },
  ],
  reasoning: [
    { claim: 'Line 2 calls reduce without an initial value.', basis: 'shown', evidence: 0 },
    { claim: 'Version A passed 0, so the change introduced it.', basis: 'shown', evidence: 1 },
    { claim: 'A caller passes an empty list.', basis: 'assumed', evidence: null },
  ],
  missingContext: ['Whether any caller can pass an empty list.'],
  requestedFiles: [],
  metadata: {
    modelVerdict: 'confirmed',
    discardedEvidence: 0,
    limitations: ['Answered by the end-to-end test.'],
    provider: 'e2e',
    model: 'e2e-stub',
    promptVersion: 'investigate-v1',
    durationMs: 1,
  },
};

test('investigates a finding on click and shows the verdict with evidence', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const sent: unknown[] = [];
  const reviewBodies: { focus?: string }[] = [];
  await page.route('**/api/review', async (route) => {
    reviewBodies.push(route.request().postDataJSON() as { focus?: string });
    await route.fulfill({ json: REVIEW });
  });
  await page.route('**/api/investigate', async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ json: INVESTIGATION });
  });

  await page.goto('/app');
  await page.getByLabel('Original (version A)').fill(ORIGINAL);
  await page.getByLabel('Modified (version B)').fill(MODIFIED);
  await page.getByLabel(/File name/).fill('total.js');
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  const review = page.getByRole('region', { name: 'AI review' });
  // Stage 8.4: a security-focused review is one click away and is sent as such.
  await review
    .getByRole('group', { name: 'Review focus' })
    .getByRole('button', { name: 'Security' })
    .click();
  await expect(review.getByText(/Only security defects/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('review-focus.png') });
  await review.getByRole('button', { name: 'Review with AI' }).click();
  const card = page.getByRole('article', { name: /reduce without initial value/ });
  const panel = card.getByRole('region', { name: 'Investigation' });
  await expect(panel.getByRole('button', { name: 'Investigate' })).toBeVisible();
  expect(sent).toHaveLength(0);
  expect(reviewBodies[0]?.focus).toBe('security');

  await panel.getByRole('button', { name: 'Investigate' }).click();
  await expect(panel.getByText('Inconclusive', { exact: true })).toBeVisible();
  await expect(panel.getByText(/The AI leaned towards/)).toBeVisible();
  await expect(
    panel.getByRole('list', { name: 'Reasoning steps' }).getByText('Assumed'),
  ).toBeVisible();
  expect(sent).toHaveLength(1);

  // The evidence jumps to the diff.
  await panel
    .getByRole('button', { name: /total\.js/ })
    .first()
    .click();
  await expect(page.locator('[data-active="true"]').first()).toBeAttached();

  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('investigation-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByRole('button', { name: /theme/i }).click();
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('investigation-light.png') });
  expect(errors).toEqual([]);
});
