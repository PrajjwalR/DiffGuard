import type { ContextSummary } from '@ai-code-reviewer/shared';
import type { PromptContextFile } from '../../context/prepare-context.js';
import type { PreparedRepository } from '../repository.js';
import { escapeSectionTags, numberedLines } from './format.js';

/**
 * Prompt sections shared by the context-aware prompts. Each prompt passes its
 * own section tags, so submitted text can never close one of its sections.
 */
export function renderContextSummary(
  summary: ContextSummary,
  files: readonly PromptContextFile[],
  tags: readonly string[],
): string {
  const escape = (text: string) => escapeSectionTags(text, tags);
  const { changedFile } = summary;
  const lines: string[] = [];

  if (!changedFile.analyzed) {
    lines.push(
      `Changed declarations: not analyzed (no analyzer for ${changedFile.language ?? 'this language'}).`,
    );
  } else if (changedFile.changedSymbols.length === 0) {
    lines.push(
      'Changed declarations: none detected (the change may be outside named declarations).',
    );
  } else {
    lines.push(
      `Changed declarations: ${changedFile.changedSymbols
        .map((symbol) => `${escape(symbol.name)} (${symbol.kind}, ${symbol.change})`)
        .join('; ')}.`,
    );
  }

  lines.push('Supplied context files shown below:');
  for (const file of files) {
    const shown =
      file.inclusion === 'excerpt'
        ? ` [excerpt: lines ${file.ranges.map(([start, end]) => `${start}–${end}`).join(', ')}]`
        : '';
    lines.push(`- ${file.path} (${file.role})${shown}: ${escape(file.reason)}`);
  }

  if (summary.unresolvedImports.length > 0) {
    lines.push(
      `Imports of the changed file that were NOT supplied (unknown to you): ${summary.unresolvedImports
        .map(escape)
        .join(', ')}.`,
    );
  }
  const excluded = summary.files.filter((file) => file.inclusion === 'excluded');
  if (excluded.length > 0) {
    lines.push(
      `Supplied but not shown (no link to the change was found): ${excluded.map((file) => file.path).join(', ')}.`,
    );
  }
  return lines.join('\n');
}

export function renderContextFile(file: PromptContextFile, tags: readonly string[]): string {
  const attributes = `path="${file.path}" language="${file.language ?? 'unknown'}" role="${file.role}" shown="${file.inclusion}"`;
  return `<context_file ${attributes}>\n${numberedLines(file.lines, file.ranges, tags)}\n</context_file>`;
}

const MARKER = {
  shown: '[shown]',
  supplied: '[supplied, not shown]',
  not_supplied: '[not supplied]',
} as const;

/** The repository map, each entry marked shown / supplied but not shown / not supplied. */
export function renderRepositoryMap(
  repository: PreparedRepository,
  tags: readonly string[],
): string {
  const escape = (text: string) => escapeSectionTags(text, tags);
  return [
    escape(repository.header),
    ...repository.entries.map((entry) => `${MARKER[entry.status]} ${escape(entry.line)}`),
    ...(repository.footer ? [escape(repository.footer)] : []),
  ].join('\n');
}
