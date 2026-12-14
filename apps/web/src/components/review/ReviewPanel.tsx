import { FINDING_ORIGINS, REVIEW_LIMITS, SEVERITIES, countLines } from '@ai-code-reviewer/shared';
import type {
  ContextSummary,
  FindingOrigin,
  RepositorySummary,
  ReviewFocus,
  ReviewFinding,
  ReviewRequest,
  ReviewResult,
  Severity,
} from '@ai-code-reviewer/shared';
import {
  KeyRound,
  Braces,
  Bug,
  FileCode,
  FileText,
  FlaskConical,
  GitBranch,
  FilePlus2,
  LoaderCircle,
  Lock,
  Network,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  TriangleExclamationPoint,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { InvestigationState } from '../../hooks/useInvestigations';
import type { ReviewState } from '../../hooks/useReview';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Callout } from '../../ui/Callout';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { SkeletonCard } from '../../ui/Skeleton';
import { INCLUSION_LABEL } from '../context/context-labels';
import { FindingCard } from './FindingCard';
import { InvestigationPanel } from './InvestigationPanel';
import { ChangeSecretsNotice } from './ChangeSecretsNotice';
import { RetryNote } from './RetryNote';
import type { ChangeSecrets } from '../../changes/change-secrets';
import type { JumpTarget } from './FindingCard';
import { ORIGIN_LABEL, SEVERITY_LABEL } from './labels';
import styles from './ReviewPanel.module.css';
import { plural } from '../../format';

/** The configured AI provider, from `GET /api/health`. */
export interface ProviderInfo {
  label: string;
  model: string;
  configured: boolean;
  /** `user`: the person reviewing brings their own key (ADR-057). */
  keySource: 'server' | 'user';
}

/** Errors that the user's key settings can fix. */
const KEY_ERROR_CODES = new Set([
  'API_KEY_REQUIRED',
  'PROVIDER_AUTH_FAILED',
  'PROVIDER_QUOTA_EXCEEDED',
  'PROVIDER_REQUEST_REJECTED',
]);

/** A related file as the ready state lists it. */
export interface ReadyFile {
  path: string;
  /** From the last context check; `null` when the files have not been checked. */
  role: 'source' | 'test' | 'types' | 'other' | null;
  sent: boolean | null;
}

interface ReviewPanelProps {
  /** The request that produced the diff currently on screen (with related files). */
  request: ReviewRequest;
  hasChanges: boolean;
  /** The inputs were edited after comparing; reviewing now would not match the diff. */
  isStale: boolean;
  state: ReviewState;
  provider: ProviderInfo | null;
  relatedFiles: readonly ReadyFile[];
  /** Why the related files block a review (e.g. an invalid path), or null. */
  contextBlockedReason: string | null;
  /** Opens AI provider settings (user keys). */
  onOpenKeySettings?: (() => void) | undefined;
  /** Secret findings in the changed code (ADR-054). */
  changeSecrets: ChangeSecrets;
  changeSecretsConfirmed: boolean;
  onConfirmChangeSecrets: (confirmed: boolean) => void;
  /** The related files changed since the review on screen was requested. */
  isContextStale: boolean;
  activeFindingId: string | null;
  expandedIds: ReadonlySet<string>;
  onToggleFinding: (id: string) => void;
  onExpandAll: (ids: readonly string[]) => void;
  onJump: (target: JumpTarget, findingId: string) => void;
  onCopyFinding: (finding: ReviewFinding) => void;
  onReview: () => void;
  onCancel: () => void;
  /** Adds files the AI asked to see (from the project folder) and reviews again. */
  onAddRequested: (paths: readonly string[]) => void;
  /** Why requested files cannot be added now, or null when they can. */
  requestedBlockedReason: string | null;
  isAddingRequested: boolean;
  /** Investigations of this review's findings, by finding id (Phase 5). */
  investigations: ReadonlyMap<string, InvestigationState>;
  onInvestigate: (finding: ReviewFinding) => void;
  onCancelInvestigation: (findingId: string) => void;
  /** What the review looks for (Stage 8.4). */
  focus: ReviewFocus;
  onFocusChange: (focus: ReviewFocus) => void;
  /** Adds files an investigation asked for and investigates that finding again. */
  onAddRequestedForFinding: (finding: ReviewFinding, paths: readonly string[]) => void;
}

function exceedsReviewLimits(request: ReviewRequest): boolean {
  return [request.original, request.modified].some(
    (text) =>
      text.length > REVIEW_LIMITS.maxCharsPerVersion ||
      countLines(text) > REVIEW_LIMITS.maxLinesPerVersion,
  );
}

const DISCLAIMER =
  'Findings are AI-generated assessments of the code you submitted. Verify them before acting. A clean review is not a guarantee that the code is bug-free.';

const ROLE: Readonly<Record<NonNullable<ReadyFile['role']>, { icon: LucideIcon; label: string }>> =
  {
    source: { icon: FileCode, label: 'Source' },
    test: { icon: FlaskConical, label: 'Test' },
    types: { icon: Braces, label: 'Types' },
    other: { icon: FileText, label: 'Other' },
  };

const CHECKS: readonly { icon: LucideIcon; label: string }[] = [
  { icon: Bug, label: 'Logic errors and regressions' },
  { icon: TriangleExclamationPoint, label: 'Edge cases and error handling' },
  { icon: GitBranch, label: 'Impact on callers, types, and tests' },
  { icon: ShieldCheck, label: 'Security and data integrity' },
];

/** What a security-focused review looks for (Stage 8.4). */
const SECURITY_CHECKS: readonly { icon: LucideIcon; label: string }[] = [
  { icon: Bug, label: 'Injection and path traversal' },
  { icon: Lock, label: 'Authentication and authorization' },
  { icon: ShieldCheck, label: 'Secrets and personal data exposure' },
  { icon: TriangleExclamationPoint, label: 'Unsafe input: XSS, SSRF, deserialization' },
];

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return <>{Math.max(0, Math.floor((now - since) / 1000))}s</>;
}

/** Before a review: what will be sent, what the AI checks, and the one action. */
function ReadyState({
  request,
  relatedFiles,
  provider,
  canReview,
  onReview,
  focus,
  onOpenKeySettings,
}: {
  focus: ReviewFocus;
  request: ReviewRequest;
  relatedFiles: readonly ReadyFile[];
  provider: ProviderInfo | null;
  canReview: boolean;
  onReview: () => void;
  onOpenKeySettings: (() => void) | undefined;
}) {
  const extras = request.additionalChanges ?? [];
  const kind = focus === 'security' ? 'security-focused' : 'bug-focused';
  const checks = focus === 'security' ? SECURITY_CHECKS : CHECKS;
  const listed = relatedFiles.filter((file) => file.sent !== false);
  const notSent = relatedFiles.length - listed.length;
  const chars =
    request.original.length +
    request.modified.length +
    extras.reduce((sum, change) => sum + change.original.length + change.modified.length, 0) +
    (request.context ?? []).reduce((sum, file) => sum + file.content.length, 0);
  const checked = relatedFiles.some((file) => file.sent !== null);
  const map = request.repository ?? null;

  return (
    <div className={styles.ready}>
      <div className={styles.readyHead}>
        <div className={styles.stateIcon}>
          <Sparkles size={20} aria-hidden />
        </div>
        <div>
          <h3>Ready for an AI review</h3>
          <p>
            {extras.length > 0
              ? `Sends both versions of all ${extras.length + 1} changed files, together in one request, ${relatedFiles.length > 0 ? `plus up to ${plural(relatedFiles.length, 'related file')}, ` : ''}to the configured AI provider for a ${kind} review of the whole change.`
              : relatedFiles.length > 0
                ? `Sends both versions of the changed file and up to ${plural(relatedFiles.length, 'related file')} to the configured AI provider for a ${kind} review. Files with no link to the change are left out.`
                : `Sends both versions of this file to the configured AI provider for a ${kind} review.`}{' '}
            {map &&
              `A map of ${plural(map.entries.length, 'related file path')} from your project folder goes with it, so the AI can ask for files it needs. `}
            Nothing is sent until you click.
          </p>
        </div>
      </div>

      <div className={styles.readyGrid}>
        <section className={styles.readyBox} aria-label="What will be sent">
          <h4>{checked || relatedFiles.length === 0 ? 'Will be sent' : 'Will be considered'}</h4>
          <ul className={styles.sendList}>
            <li>
              <FileCode size={14} aria-hidden />
              <span className={styles.sendPath}>{request.fileName ?? 'Changed file'}</span>
              <Badge tone="accent">Changed</Badge>
            </li>
            {extras.map((change) => (
              <li key={change.fileName}>
                <FileCode size={14} aria-hidden />
                <span className={styles.sendPath}>{change.fileName}</span>
                <Badge tone="accent">Changed</Badge>
              </li>
            ))}
            {listed.map((file) => {
              const role = file.role ? ROLE[file.role] : null;
              const Icon = role?.icon ?? FileText;
              return (
                <li key={file.path}>
                  <Icon size={14} aria-hidden />
                  <span className={styles.sendPath}>{file.path}</span>
                  {role && <Badge>{role.label}</Badge>}
                </li>
              );
            })}
            {map && (
              <li>
                <Network size={14} aria-hidden />
                <span className={styles.sendPath}>
                  Repository map: {plural(map.entries.length, 'path')}, no contents
                </span>
                <Badge>Map</Badge>
              </li>
            )}
          </ul>
          <p className={styles.fine}>
            ≈ {chars.toLocaleString('en-US')} characters
            {notSent > 0 && ` · ${plural(notSent, 'unrelated file')} not sent`}
            {!checked &&
              relatedFiles.length > 0 &&
              ' · use Check context to see which files are sent'}
          </p>
        </section>

        <section className={styles.readyBox} aria-label="What the AI checks">
          <h4>The AI checks for</h4>
          <ul className={styles.checkList}>
            {checks.map(({ icon: Icon, label }) => (
              <li key={label}>
                <Icon size={14} aria-hidden /> {label}
              </li>
            ))}
          </ul>
          <p className={styles.fine}>
            Every finding is checked against your code before it is shown.
          </p>
        </section>
      </div>

      <div className={styles.readyActions}>
        <Button
          variant="primary"
          size="lg"
          icon={<Sparkles size={16} aria-hidden />}
          onClick={onReview}
          disabled={!canReview}
        >
          Review with AI
        </Button>
        {provider?.keySource === 'user' ? (
          provider.configured ? (
            <span className={styles.fine}>
              <Lock size={12} aria-hidden /> Your key · {provider.label} · {provider.model} · kept
              in this tab only
            </span>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              icon={<KeyRound size={14} aria-hidden />}
              onClick={onOpenKeySettings}
            >
              Add your API key to review
            </Button>
          )
        ) : (
          <span className={styles.fine}>
            <Lock size={12} aria-hidden /> API key stays on the server
            {provider && ` · ${provider.label} · ${provider.model}`}
          </span>
        )}
      </div>
    </div>
  );
}

function ContextUsed({
  context,
  repository,
}: {
  context: ContextSummary;
  repository: RepositorySummary | null;
}) {
  const { totals } = context;
  return (
    <details className={styles.context}>
      <summary>
        Reviewed with {plural(totals.includedFiles, 'related file')}
        <span>
          {totals.excerptedFiles > 0 && ` (${totals.excerptedFiles} as excerpts)`}
          {totals.excludedFiles > 0 && ` · ${totals.excludedFiles} not sent`}
          {repository && ` · map of ${plural(repository.entries, 'related path')}`}
        </span>
      </summary>
      <ul>
        {context.files.map((file) => (
          <li key={file.path}>
            <code>{file.path}</code> — <strong>{INCLUSION_LABEL[file.inclusion]}</strong>:{' '}
            {file.reason}
          </li>
        ))}
      </ul>
    </details>
  );
}

function toggleIn<T>(set: ReadonlySet<T>, value: T): Set<T> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

/** Files from the repository map that the AI asked to see, with the one follow-up action. */
function RequestedFiles({
  files,
  blockedReason,
  busy,
  onAdd,
}: {
  files: ReviewResult['summary']['requestedFiles'];
  blockedReason: string | null;
  busy: boolean;
  onAdd: (paths: readonly string[]) => void;
}) {
  return (
    <Callout tone="info" title="Files the AI asked to see">
      <ul className={styles.requested}>
        {files.map((file) => (
          <li key={file.path}>
            <code>{file.path}</code>: {file.reason}
          </li>
        ))}
      </ul>
      <div className={styles.calloutAction}>
        <Button
          size="sm"
          icon={<FilePlus2 size={14} aria-hidden />}
          onClick={() => {
            onAdd(files.map((file) => file.path));
          }}
          disabled={blockedReason !== null || busy}
        >
          {busy
            ? 'Adding…'
            : `Add ${files.length === 1 ? 'this file' : `these ${files.length} files`} and review again`}
        </Button>
        <span className={styles.fine}>
          {blockedReason ??
            `Reads ${files.length === 1 ? 'it' : 'them'} from your project folder, adds ${files.length === 1 ? 'it' : 'them'} to Related files, and sends a new review.`}
        </span>
      </div>
    </Callout>
  );
}

function ReviewResultView({
  result,
  activeFindingId,
  expandedIds,
  onToggleFinding,
  onExpandAll,
  onJump,
  onCopyFinding,
  onAddRequested,
  requestedBlockedReason,
  isAddingRequested,
  investigations,
  onInvestigate,
  onCancelInvestigation,
  onAddRequestedForFinding,
  investigateBlockedReason,
}: {
  result: ReviewResult;
} & Pick<
  ReviewPanelProps,
  | 'activeFindingId'
  | 'expandedIds'
  | 'onToggleFinding'
  | 'onExpandAll'
  | 'onJump'
  | 'onCopyFinding'
  | 'onAddRequested'
  | 'requestedBlockedReason'
  | 'isAddingRequested'
  | 'investigations'
  | 'onInvestigate'
  | 'onCancelInvestigation'
  | 'onAddRequestedForFinding'
> & { investigateBlockedReason: string | null }) {
  const [hidden, setHidden] = useState<ReadonlySet<Severity>>(new Set());
  const [hiddenOrigins, setHiddenOrigins] = useState<ReadonlySet<FindingOrigin>>(new Set());
  const { summary, findings, metadata } = result;
  const visible = findings.filter(
    (finding) => !hidden.has(finding.severity) && !hiddenOrigins.has(finding.origin),
  );
  const presentSeverities = SEVERITIES.filter((severity) => summary.bySeverity[severity] > 0);
  const originCounts = Object.fromEntries(
    FINDING_ORIGINS.map((origin) => [origin, findings.filter((f) => f.origin === origin).length]),
  ) as Record<FindingOrigin, number>;
  // Only useful when both kinds are present.
  const showOriginFilter = originCounts.cross_file > 0 && originCounts.changed_file > 0;

  if (result.status === 'no_changes') {
    return <p className={styles.clean}>{summary.overallAssessment}</p>;
  }

  return (
    <div className={styles.result}>
      <RetryNote providerCalls={metadata.providerCalls} />
      <div className={styles.summary}>
        <div className={styles.summaryRow}>
          <p className={styles.count}>
            {summary.totalFindings === 0
              ? metadata.focus === 'security'
                ? 'No security issues found in the reviewed change'
                : 'No issues found in the reviewed change'
              : `${summary.totalFindings} ${summary.totalFindings === 1 ? 'finding' : 'findings'}`}
            {metadata.focus === 'security' && (
              <>
                {' '}
                <Badge tone="accent">
                  <ShieldCheck size={12} aria-hidden /> Security focus
                </Badge>
              </>
            )}
          </p>
          {presentSeverities.length > 0 && (
            <div className={styles.severities} role="group" aria-label="Filter by severity">
              {presentSeverities.map((severity) => (
                <button
                  key={severity}
                  type="button"
                  className={styles.severity}
                  data-severity={severity}
                  aria-pressed={!hidden.has(severity)}
                  onClick={() => {
                    setHidden((current) => toggleIn(current, severity));
                  }}
                >
                  {SEVERITY_LABEL[severity]} {summary.bySeverity[severity]}
                </button>
              ))}
            </div>
          )}
        </div>
        <p className={styles.assessment}>{summary.overallAssessment}</p>
        {summary.majorRisk && (
          <p className={styles.risk}>
            <TriangleExclamationPoint size={14} aria-hidden />
            <span>
              <strong>Major risk:</strong> {summary.majorRisk}
            </span>
          </p>
        )}
        {metadata.context && (
          <ContextUsed context={metadata.context} repository={metadata.repository} />
        )}
      </div>

      {findings.length > 0 && (
        <div className={styles.toolbar}>
          {showOriginFilter && (
            <div className={styles.origins} role="group" aria-label="Filter by origin">
              {FINDING_ORIGINS.map((origin) => (
                <button
                  key={origin}
                  type="button"
                  className={styles.origin}
                  aria-pressed={!hiddenOrigins.has(origin)}
                  onClick={() => {
                    setHiddenOrigins((current) => toggleIn(current, origin));
                  }}
                >
                  {ORIGIN_LABEL[origin]} {originCounts[origin]}
                </button>
              ))}
            </div>
          )}
          <div className={styles.expandControls}>
            <button
              type="button"
              className={styles.link}
              onClick={() => {
                onExpandAll(findings.map((finding) => finding.id));
              }}
            >
              Expand all
            </button>
            <button
              type="button"
              className={styles.link}
              onClick={() => {
                onExpandAll([]);
              }}
            >
              Collapse all
            </button>
          </div>
        </div>
      )}

      {findings.length > 0 && (
        <div className={styles.findings}>
          {visible.length === 0 ? (
            <p className={styles.muted}>No findings match the selected filters.</p>
          ) : (
            visible.map((finding) => {
              const investigation = investigations.get(finding.id);
              return (
                <FindingCard
                  key={finding.id}
                  finding={finding}
                  verdict={
                    investigation?.status === 'success' ? investigation.result.verdict : undefined
                  }
                  investigation={
                    <InvestigationPanel
                      state={investigation}
                      blockedReason={investigateBlockedReason}
                      onInvestigate={() => {
                        onInvestigate(finding);
                      }}
                      onCancel={() => {
                        onCancelInvestigation(finding.id);
                      }}
                      onJump={(target) => {
                        onJump(target, finding.id);
                      }}
                      onAddRequested={(paths) => {
                        onAddRequestedForFinding(finding, paths);
                      }}
                      requestedBlockedReason={requestedBlockedReason}
                      isAddingRequested={isAddingRequested}
                    />
                  }
                  expanded={expandedIds.has(finding.id)}
                  active={activeFindingId === finding.id}
                  onToggle={() => {
                    onToggleFinding(finding.id);
                  }}
                  onJump={(target) => {
                    onJump(target, finding.id);
                  }}
                  onCopy={() => {
                    onCopyFinding(finding);
                  }}
                />
              );
            })
          )}
        </div>
      )}

      {summary.totalFindings === 0 && (
        <div className={styles.cleanCard}>
          <div className={`${styles.stateIcon} ${styles.stateIconSuccess}`}>
            <ShieldCheck size={20} aria-hidden />
          </div>
          <p className={styles.clean}>
            The AI did not identify defects in this change. It may still contain bugs this review
            cannot detect, especially ones involving code{' '}
            {metadata.scope === 'diff_only' ? 'outside this file' : 'that was not supplied'}.
          </p>
        </div>
      )}

      {summary.missingContext.length > 0 && (
        <Callout tone="info" title="What the AI could not determine">
          <ul>
            {summary.missingContext.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </Callout>
      )}

      {summary.requestedFiles.length > 0 && (
        <RequestedFiles
          files={summary.requestedFiles}
          blockedReason={requestedBlockedReason}
          busy={isAddingRequested}
          onAdd={onAddRequested}
        />
      )}

      <details className={styles.limitations}>
        <summary>Review limitations and details</summary>
        <ul>
          {metadata.limitations.map((limitation) => (
            <li key={limitation}>{limitation}</li>
          ))}
        </ul>
        <p className={styles.fine}>
          {[
            metadata.model && `Model: ${metadata.model}`,
            metadata.promptVersion && `Prompt: ${metadata.promptVersion}`,
            `Took ${(metadata.durationMs / 1000).toFixed(1)}s`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </details>

      {findings.length > 1 && (
        <p className={`${styles.fine} ${styles.shortcut}`}>
          <kbd>j</kbd> / <kbd>k</kbd> next / previous finding
        </p>
      )}
    </div>
  );
}

/** Step 3: the AI review of the compared change, in every state. */
export function ReviewPanel(props: ReviewPanelProps) {
  const { request, hasChanges, isStale, state, contextBlockedReason, isContextStale } = props;
  const tooLarge = exceedsReviewLimits(request);
  const secretsBlock =
    props.changeSecrets.blocked ||
    (props.changeSecrets.needsConfirmation && !props.changeSecretsConfirmed);
  const needsKey = props.provider?.keySource === 'user' && !props.provider.configured;
  const canReview =
    hasChanges &&
    !isStale &&
    !tooLarge &&
    contextBlockedReason === null &&
    !secretsBlock &&
    !needsKey;
  const relatedCount = request.context?.length ?? 0;

  let body: ReactNode;
  if (state.status === 'loading') {
    body = (
      <div className={styles.reviewing}>
        <div className={styles.reviewingBar} role="status">
          <LoaderCircle size={16} className={styles.spin} aria-hidden />
          <span>
            Reviewing the change
            {relatedCount > 0 && ` with ${plural(relatedCount, 'related file')}`}…{' '}
            <Elapsed since={state.startedAt} />
          </span>
          <Button variant="ghost" size="sm" onClick={props.onCancel}>
            Cancel
          </Button>
        </div>
        <SkeletonCard />
        <SkeletonCard delay={120} />
        <SkeletonCard delay={240} />
        <p className={styles.fine}>
          Usually under two minutes. If the AI provider is briefly busy, the server retries once
          automatically. Cancel stops the request; nothing is saved.
        </p>
      </div>
    );
  } else if (state.status === 'error') {
    body = (
      <div role="alert">
        <Callout tone="danger" title="The review could not be completed">
          <p>Review failed: {state.message}</p>
          {state.code && KEY_ERROR_CODES.has(state.code) && props.onOpenKeySettings ? (
            <div className={styles.calloutAction}>
              <Button
                size="sm"
                icon={<KeyRound size={14} aria-hidden />}
                onClick={props.onOpenKeySettings}
              >
                AI provider settings
              </Button>
            </div>
          ) : (
            state.retryable && (
              <div className={styles.calloutAction}>
                <Button
                  size="sm"
                  icon={<RefreshCw size={14} aria-hidden />}
                  onClick={props.onReview}
                  disabled={!canReview}
                >
                  Retry review
                </Button>
              </div>
            )
          )}
        </Callout>
      </div>
    );
  } else if (state.status === 'success') {
    body = (
      <ReviewResultView
        key={state.reviewId}
        result={state.result}
        activeFindingId={props.activeFindingId}
        expandedIds={props.expandedIds}
        onToggleFinding={props.onToggleFinding}
        onExpandAll={props.onExpandAll}
        onJump={props.onJump}
        onCopyFinding={props.onCopyFinding}
        onAddRequested={props.onAddRequested}
        requestedBlockedReason={
          isStale
            ? 'Compare again first: the code changed since this review.'
            : props.requestedBlockedReason
        }
        isAddingRequested={props.isAddingRequested}
        investigations={props.investigations}
        onInvestigate={props.onInvestigate}
        onCancelInvestigation={props.onCancelInvestigation}
        onAddRequestedForFinding={props.onAddRequestedForFinding}
        investigateBlockedReason={
          isStale ? 'Compare again first: the code changed since this review.' : null
        }
      />
    );
  } else if (!hasChanges) {
    body = <p className={styles.muted}>There are no line changes to review.</p>;
  } else {
    body = (
      <ReadyState
        request={request}
        relatedFiles={props.relatedFiles}
        provider={props.provider}
        canReview={canReview}
        onReview={props.onReview}
        focus={props.focus}
        onOpenKeySettings={props.onOpenKeySettings}
      />
    );
  }

  const metadata = state.status === 'success' ? state.result.metadata : null;

  return (
    <section className={styles.panel} aria-labelledby="review-heading">
      <header className={styles.header}>
        <div className={styles.headerTitle}>
          <Sparkles size={16} className={styles.accentIcon} aria-hidden />
          <h2 id="review-heading" className={styles.heading}>
            AI review
          </h2>
          {metadata?.model && (
            <Badge>
              {metadata.model} · {(metadata.durationMs / 1000).toFixed(1)}s
            </Badge>
          )}
        </div>
        {state.status === 'success' && (
          <Button
            variant="ghost"
            size="sm"
            icon={<RefreshCw size={14} aria-hidden />}
            onClick={props.onReview}
            disabled={!canReview}
          >
            Review again
          </Button>
        )}
      </header>

      <div className={styles.body}>
        <p className={styles.disclaimer}>
          {DISCLAIMER}{' '}
          <a href="/privacy.html" target="_blank" rel="noopener" className={styles.disclaimerLink}>
            What is sent, and where
          </a>
        </p>
        {state.status !== 'loading' && hasChanges && (
          <div className={styles.focus}>
            <SegmentedControl
              label="Review focus"
              size="sm"
              value={props.focus}
              onChange={props.onFocusChange}
              options={[
                { value: 'general', label: 'General' },
                { value: 'security', label: 'Security' },
              ]}
            />
            <span className={styles.fine}>
              {props.focus === 'security'
                ? 'Only security defects, each traced from untrusted input to a sensitive operation.'
                : 'Bugs and regressions of every kind, security included.'}
            </span>
          </div>
        )}
        {isStale && state.status !== 'loading' && (
          <p className={styles.notice}>
            The inputs changed since this comparison. Compare again to review the current code.
          </p>
        )}
        {contextBlockedReason && state.status !== 'loading' && (
          <p className={styles.notice}>{contextBlockedReason}</p>
        )}
        {hasChanges && !isStale && state.status !== 'loading' && (
          <ChangeSecretsNotice
            secrets={props.changeSecrets}
            confirmed={props.changeSecretsConfirmed}
            onConfirm={props.onConfirmChangeSecrets}
          />
        )}
        {isContextStale && state.status === 'success' && (
          <p className={styles.notice}>
            {(state.request.focus ?? 'general') !== props.focus
              ? 'The review focus changed since this review. Review again to apply it.'
              : 'The related files changed since this review. Review again to include the current files.'}
          </p>
        )}
        {tooLarge && (
          <p className={styles.notice}>
            AI review accepts at most {REVIEW_LIMITS.maxCharsPerVersion.toLocaleString('en-US')}{' '}
            characters and {REVIEW_LIMITS.maxLinesPerVersion.toLocaleString('en-US')} lines per
            version.
          </p>
        )}
        {body}
      </div>
    </section>
  );
}
