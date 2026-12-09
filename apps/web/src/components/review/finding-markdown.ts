import type { InvestigationResult, ReviewFinding } from '@ai-code-reviewer/shared';
import { CATEGORY_LABEL, CONFIDENCE_LABEL, formatLocation, SEVERITY_LABEL } from './labels';

const fence = (code: string) => {
  const ticks = code.includes('```') ? '````' : '```';
  return `${ticks}\n${code}\n${ticks}`;
};

const VERDICT_LABEL = { confirmed: 'Confirmed', refuted: 'Refuted', inconclusive: 'Inconclusive' };

/** A finding as Markdown (with its investigation, if any), for a pull request, ticket, or chat. */
export function findingToMarkdown(
  finding: ReviewFinding,
  investigation?: InvestigationResult,
): string {
  const lines = [
    `### ${finding.id} · ${SEVERITY_LABEL[finding.severity]}: ${finding.title}`,
    '',
    `**Location:** ${formatLocation(finding.fileName, finding.location)}  `,
    `**Category:** ${CATEGORY_LABEL[finding.category]} · **Evidence:** ${CONFIDENCE_LABEL[finding.confidence]}`,
    '',
    finding.summary,
    '',
    `- **What's wrong:** ${finding.explanation}`,
    `- **Why it is incorrect:** ${finding.whyIncorrect}`,
    `- **When it happens:** ${finding.trigger}`,
    `- **Impact:** ${finding.impact}`,
    '',
    fence(finding.evidence),
  ];
  for (const related of finding.related) {
    lines.push(
      '',
      `**Related:** ${formatLocation(related.fileName, related.location)} — ${related.relationship}`,
      fence(related.evidence),
    );
  }
  if (investigation) {
    lines.push(
      '',
      `**Investigation: ${VERDICT_LABEL[investigation.verdict]}.** ${investigation.summary}`,
    );
    for (const item of investigation.evidence) {
      lines.push(
        '',
        `${item.supports === 'finding' ? 'For' : 'Against'}: ${formatLocation(item.fileName, item.location)} — ${item.explanation}`,
        fence(item.quote),
      );
    }
  }
  lines.push(
    '',
    `**Suggested fix:** ${finding.remediation}`,
    '',
    '_AI-generated assessment; verify before acting._',
  );
  return lines.join('\n');
}
