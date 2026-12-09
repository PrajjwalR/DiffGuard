import type { InvestigationResult, InvestigationVerdict } from '@ai-code-reviewer/shared';
import {
  CircleCheck,
  CircleHelp,
  CircleX,
  FileCode,
  FilePlus2,
  LoaderCircle,
  RefreshCw,
  SearchCheck,
  ShieldCheck,
  TriangleExclamationPoint,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { InvestigationState } from '../../hooks/useInvestigations';
import { Badge } from '../../ui/Badge';
import type { BadgeTone } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Callout } from '../../ui/Callout';
import type { JumpTarget } from './FindingCard';
import { formatLocation } from './labels';
import { RetryNote } from './RetryNote';
import styles from './InvestigationPanel.module.css';

export const VERDICT: Readonly<
  Record<InvestigationVerdict, { label: string; tone: BadgeTone; icon: LucideIcon; text: string }>
> = {
  confirmed: {
    label: 'Confirmed',
    tone: 'danger',
    icon: CircleCheck,
    text: 'The failing path was traced through the code.',
  },
  refuted: {
    label: 'Refuted',
    tone: 'success',
    icon: CircleX,
    text: 'The code shows this cannot happen as described.',
  },
  inconclusive: {
    label: 'Inconclusive',
    tone: 'warning',
    icon: CircleHelp,
    text: 'The code that was sent cannot settle it.',
  },
};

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

/** A verdict as a small label, for the finding header. */
export function VerdictBadge({ verdict }: { verdict: InvestigationVerdict }) {
  const { label, tone, icon: Icon } = VERDICT[verdict];
  return (
    <Badge tone={tone}>
      <Icon size={12} aria-hidden /> {label}
    </Badge>
  );
}

function Result({
  result,
  onJump,
  onAddRequested,
  requestedBlockedReason,
  busy,
}: {
  result: InvestigationResult;
  onJump: (target: JumpTarget) => void;
  onAddRequested: (paths: readonly string[]) => void;
  requestedBlockedReason: string | null;
  busy: boolean;
}) {
  const verdict = VERDICT[result.verdict];
  const Icon = verdict.icon;
  const requested = result.requestedFiles;
  return (
    <div className={styles.result} data-verdict={result.verdict}>
      <p className={styles.verdict}>
        <Icon size={16} aria-hidden />
        <strong>{verdict.label}</strong>
        <span className={styles.muted}>{verdict.text}</span>
      </p>
      <p className={styles.summary}>{result.summary}</p>
      <RetryNote providerCalls={result.metadata.providerCalls} />

      {result.metadata.modelVerdict !== result.verdict && (
        <p className={styles.override}>
          <TriangleExclamationPoint size={13} aria-hidden />
          <span>
            The AI leaned towards <strong>{VERDICT[result.metadata.modelVerdict].label}</strong>,
            but that verdict needs code that was not shown or could not be verified, so it is shown
            as inconclusive.
          </span>
        </p>
      )}

      {result.reasoning.length > 0 && (
        <div>
          <h5 className={styles.subTitle}>How the verdict was reached</h5>
          <ol className={styles.steps} aria-label="Reasoning steps">
            {result.reasoning.map((step, index) => (
              <li key={index} data-basis={step.basis}>
                <Badge tone={step.basis === 'shown' ? 'neutral' : 'warning'}>
                  {step.basis === 'shown' ? 'Shown' : 'Assumed'}
                </Badge>
                <span>
                  {step.claim}
                  {step.evidence !== null && (
                    <span className={styles.muted}> (quote {step.evidence + 1})</span>
                  )}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {result.evidence.length > 0 && (
        <ul className={styles.evidence} aria-label="Investigation evidence">
          {result.evidence.map((item, index) => (
            <li key={index} data-supports={item.supports}>
              <div className={styles.evidenceHead}>
                <span className={styles.quoteNumber}>Quote {index + 1}</span>
                <Badge tone={item.supports === 'finding' ? 'danger' : 'success'}>
                  {item.supports === 'finding' ? 'Supports the finding' : 'Against the finding'}
                </Badge>
                <button
                  type="button"
                  className={styles.location}
                  disabled={item.location.precision !== 'exact'}
                  onClick={() => {
                    onJump({ fileName: item.fileName, location: item.location });
                  }}
                >
                  <FileCode size={13} aria-hidden />
                  {formatLocation(item.fileName, item.location)}
                </button>
              </div>
              <pre className={styles.quote}>
                <code>{item.quote}</code>
              </pre>
              <p className={styles.explanation}>{item.explanation}</p>
              {!item.evidenceVerified && (
                <p className={styles.warning}>
                  <TriangleExclamationPoint size={12} aria-hidden /> This quote could not be matched
                  at the cited lines of the code. Treat it with extra caution.
                </p>
              )}
            </li>
          ))}
        </ul>
      )}

      {result.missingContext.length > 0 && (
        <div>
          <h5 className={styles.subTitle}>Could not be determined</h5>
          <ul className={styles.list}>
            {result.missingContext.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      )}

      {requested.length > 0 && (
        <div className={styles.requested}>
          <h5 className={styles.subTitle}>Files that would settle it</h5>
          <ul className={styles.list}>
            {requested.map((file) => (
              <li key={file.path}>
                <code>{file.path}</code>: {file.reason}
              </li>
            ))}
          </ul>
          <div className={styles.actions}>
            <Button
              size="sm"
              icon={<FilePlus2 size={14} aria-hidden />}
              disabled={requestedBlockedReason !== null || busy}
              onClick={() => {
                onAddRequested(requested.map((file) => file.path));
              }}
            >
              {busy
                ? 'Adding…'
                : `Add ${requested.length === 1 ? 'this file' : `these ${requested.length} files`} and investigate again`}
            </Button>
            {requestedBlockedReason && (
              <span className={styles.muted}>{requestedBlockedReason}</span>
            )}
          </div>
        </div>
      )}

      <details className={styles.limitations}>
        <summary>How this was checked</summary>
        <ul>
          {result.metadata.limitations.map((limitation) => (
            <li key={limitation}>{limitation}</li>
          ))}
        </ul>
        <p className={styles.muted}>
          {result.metadata.model} · Prompt: {result.metadata.promptVersion} · Took{' '}
          {(result.metadata.durationMs / 1000).toFixed(1)}s
        </p>
      </details>
    </div>
  );
}

interface InvestigationPanelProps {
  state: InvestigationState | undefined;
  /** Why investigating is unavailable now (e.g. stale code), or null. */
  blockedReason: string | null;
  onInvestigate: () => void;
  onCancel: () => void;
  onJump: (target: JumpTarget) => void;
  onAddRequested: (paths: readonly string[]) => void;
  requestedBlockedReason: string | null;
  isAddingRequested: boolean;
}

/**
 * Phase 5: one focused AI check of a finding, only when the user asks. Shows
 * the verdict with the quoted code for and against it.
 */
export function InvestigationPanel({
  state,
  blockedReason,
  onInvestigate,
  onCancel,
  onJump,
  onAddRequested,
  requestedBlockedReason,
  isAddingRequested,
}: InvestigationPanelProps) {
  return (
    <section className={styles.panel} aria-label="Investigation">
      <div className={styles.head}>
        <h4 className={styles.title}>
          <SearchCheck size={14} aria-hidden /> Investigation
        </h4>
        {state?.status === 'success' && (
          <Button
            variant="ghost"
            size="sm"
            icon={<RefreshCw size={13} aria-hidden />}
            disabled={blockedReason !== null}
            onClick={onInvestigate}
          >
            Investigate again
          </Button>
        )}
      </div>

      {state === undefined && (
        <div className={styles.idle}>
          <Button
            size="sm"
            icon={<ShieldCheck size={14} aria-hidden />}
            disabled={blockedReason !== null}
            onClick={onInvestigate}
          >
            Investigate
          </Button>
          <span className={styles.muted}>
            {blockedReason ??
              'One focused AI check of this finding: it sends the same code again and looks for evidence for and against it.'}
          </span>
        </div>
      )}

      {state?.status === 'loading' && (
        <div className={styles.loading} role="status">
          <LoaderCircle size={15} className={styles.spin} aria-hidden />
          <span>
            Investigating… <Elapsed since={state.startedAt} />
          </span>
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      )}

      {state?.status === 'error' && (
        <Callout tone="danger" title="The investigation could not be completed" role="alert">
          <p>{state.message}</p>
          {state.retryable && (
            <div className={styles.actions}>
              <Button
                size="sm"
                icon={<RefreshCw size={13} aria-hidden />}
                disabled={blockedReason !== null}
                onClick={onInvestigate}
              >
                Try again
              </Button>
            </div>
          )}
        </Callout>
      )}

      {state?.status === 'success' && (
        <Result
          result={state.result}
          onJump={onJump}
          onAddRequested={onAddRequested}
          requestedBlockedReason={requestedBlockedReason}
          busy={isAddingRequested}
        />
      )}
    </section>
  );
}
