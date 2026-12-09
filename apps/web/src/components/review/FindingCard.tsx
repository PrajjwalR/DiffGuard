import type {
  FindingLocation,
  InvestigationVerdict,
  RelatedLocation,
  ReviewFinding,
  Severity,
} from '@ai-code-reviewer/shared';
import {
  ChevronRight,
  CircleExclamationPoint,
  Copy,
  Crosshair,
  FileCode,
  GitBranch,
  Info,
  OctagonExclamationPoint,
  TriangleExclamationPoint,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Badge } from '../../ui/Badge';
import { Button, IconButton } from '../../ui/Button';
import { Callout } from '../../ui/Callout';
import {
  CATEGORY_LABEL,
  CONFIDENCE_HINT,
  CONFIDENCE_LABEL,
  formatLocation,
  SEVERITY_LABEL,
} from './labels';
import { VerdictBadge } from './InvestigationPanel';
import styles from './FindingCard.module.css';

const SEVERITY_ICON: Readonly<Record<Severity, LucideIcon>> = {
  critical: OctagonExclamationPoint,
  high: TriangleExclamationPoint,
  medium: CircleExclamationPoint,
  low: Info,
  info: Info,
};

const CONFIDENCE_DOTS = { high: 3, medium: 2, low: 1 } as const;

const UNVERIFIED_WARNING =
  'This quote could not be matched at the cited lines of the submitted code (or is too short to check). Treat this finding with extra caution.';

export type JumpTarget = { fileName: string | null; location: FindingLocation };

/** Whether a location can be shown: exact lines in the changed file or a supplied file. */
const canJump = (location: FindingLocation) => location.precision === 'exact';

interface FindingCardProps {
  finding: ReviewFinding;
  expanded: boolean;
  active: boolean;
  onToggle: () => void;
  onJump: (target: JumpTarget) => void;
  onCopy: () => void;
  /** The investigation verdict, shown in the header once there is one. */
  verdict?: InvestigationVerdict | undefined;
  /** The investigation section (Phase 5), shown in the details. */
  investigation?: ReactNode;
}

function RelatedCode({
  related,
  onJump,
}: {
  related: readonly RelatedLocation[];
  onJump: (target: JumpTarget) => void;
}) {
  return (
    <div className={styles.section}>
      <h4 className={styles.sectionTitle}>Related code</h4>
      <ul className={styles.related}>
        {related.map((entry, index) => (
          <li key={index} className={styles.relatedItem}>
            <div className={styles.relatedHead}>
              <button
                type="button"
                className={styles.location}
                disabled={!canJump(entry.location)}
                onClick={() => {
                  onJump({ fileName: entry.fileName, location: entry.location });
                }}
              >
                <FileCode size={13} aria-hidden />
                {formatLocation(entry.fileName, entry.location)}
              </button>
              <span className={styles.relationship}>{entry.relationship}</span>
            </div>
            <pre className={styles.evidence}>
              <code>{entry.evidence}</code>
            </pre>
            {!entry.evidenceVerified && <p className={styles.warning}>{UNVERIFIED_WARNING}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * One AI finding. The header (one button) carries everything needed to scan:
 * severity, title, location, origin, category, evidence strength. Details expand below.
 */
export function FindingCard({
  finding,
  expanded,
  active,
  onToggle,
  onJump,
  onCopy,
  verdict,
  investigation,
}: FindingCardProps) {
  const detailsId = `finding-${finding.id}-details`;
  const Icon = SEVERITY_ICON[finding.severity];
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [active]);

  const jumpToFinding = () => {
    onJump({ fileName: finding.fileName, location: finding.location });
  };

  return (
    <article
      ref={ref}
      className={styles.card}
      data-severity={finding.severity}
      data-active={active}
      data-open={expanded}
      data-verdict={verdict}
      aria-labelledby={`finding-${finding.id}-title`}
    >
      <div className={styles.head}>
        {/* Accordion pattern: each finding is a level-3 heading under "AI review" (h2). */}
        <h3 className={styles.heading}>
          <button
            type="button"
            className={styles.toggle}
            onClick={onToggle}
            aria-expanded={expanded}
            aria-controls={detailsId}
          >
            <span className={styles.titleRow}>
              <Badge tone={finding.severity}>
                <Icon size={12} aria-hidden /> {SEVERITY_LABEL[finding.severity]}
              </Badge>
              <span id={`finding-${finding.id}-title`} className={styles.title}>
                {finding.title}
              </span>
              {verdict && <VerdictBadge verdict={verdict} />}
            </span>
            <span className={styles.meta}>
              <span className={styles.locationText}>
                <FileCode size={12} aria-hidden />
                {formatLocation(finding.fileName, finding.location)}
              </span>
              {finding.origin === 'cross_file' && (
                <span className={styles.cross}>
                  <GitBranch size={11} aria-hidden />
                  Cross-file
                  <span className={styles.crossCount}> · {finding.related.length + 1} files</span>
                </span>
              )}
              <span>{CATEGORY_LABEL[finding.category]}</span>
              <span className={styles.confidence} title={CONFIDENCE_HINT[finding.confidence]}>
                <span className={styles.dots} aria-hidden>
                  {[1, 2, 3].map((n) => (
                    <span key={n} data-on={n <= CONFIDENCE_DOTS[finding.confidence]} />
                  ))}
                </span>
                {CONFIDENCE_LABEL[finding.confidence]}
              </span>
            </span>
          </button>
        </h3>
        <div className={styles.headActions}>
          <span className={styles.id}>{finding.id}</span>
          <IconButton
            aria-label={`Jump to the code for ${finding.id}`}
            title="Jump to code"
            disabled={!canJump(finding.location)}
            onClick={jumpToFinding}
          >
            <Crosshair size={15} aria-hidden />
          </IconButton>
          <ChevronRight size={16} className={styles.chevron} data-open={expanded} aria-hidden />
        </div>
      </div>

      {expanded && (
        <div id={detailsId} className={styles.details}>
          <p className={styles.summary}>{finding.summary}</p>
          <dl className={styles.facts}>
            <dt>Explanation</dt>
            <dd>{finding.explanation}</dd>
            <dt>Why it is incorrect</dt>
            <dd>{finding.whyIncorrect}</dd>
            <dt>When it happens</dt>
            <dd>{finding.trigger}</dd>
            <dt>Impact</dt>
            <dd>{finding.impact}</dd>
          </dl>

          <div className={styles.section}>
            <h4 className={styles.sectionTitle}>Evidence</h4>
            <pre className={styles.evidence}>
              <code>{finding.evidence}</code>
            </pre>
            {!finding.evidenceVerified && <p className={styles.warning}>{UNVERIFIED_WARNING}</p>}
          </div>

          {finding.related.length > 0 && <RelatedCode related={finding.related} onJump={onJump} />}

          <Callout tone="fix" title="Suggested fix direction">
            <p>{finding.remediation}</p>
          </Callout>

          {investigation}

          <p className={styles.confidenceNote}>
            <strong>{CONFIDENCE_LABEL[finding.confidence]}:</strong>{' '}
            {CONFIDENCE_HINT[finding.confidence]}
          </p>

          <div className={styles.actions}>
            <Button
              variant="ghost"
              size="sm"
              icon={<Crosshair size={14} aria-hidden />}
              disabled={!canJump(finding.location)}
              onClick={jumpToFinding}
            >
              Jump to code
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon={<Copy size={14} aria-hidden />}
              onClick={onCopy}
            >
              Copy as Markdown
            </Button>
          </div>
        </div>
      )}
    </article>
  );
}
