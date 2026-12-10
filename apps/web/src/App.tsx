import {
  CONTEXT_LIMITS,
  normalizeContextPath,
  PROVIDER_LABEL,
  REVIEW_LIMITS,
  USER_PROVIDERS,
} from '@ai-code-reviewer/shared';
import type {
  CompareRequest,
  RepositoryMap,
  ReviewFocus,
  ReviewFinding,
  ReviewRequest,
  ReviewResult,
  UserProvider,
} from '@ai-code-reviewer/shared';
import { GitCompareArrows, RefreshCw, Sparkles, WandSparkles } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { extraChars, isSameExtras, MAX_EXTRA_CHANGES } from './changes/change-set';
import type { ExtraChange } from './changes/change-set';
import { acknowledgeChangeSecrets, scanChangeSecrets } from './changes/change-secrets';
import { useAiCredentials } from './byok/key-store';
import { ProviderSettings } from './components/byok/ProviderSettings';
import { ChangeSetStrip } from './components/ChangeSetStrip';
import { CodePeek } from './components/CodePeek';
import { DiffFileTabs } from './components/diff/DiffFileTabs';
import { CompareForm } from './components/CompareForm';
import {
  EMPTY_FORM_VALUES,
  isSameRequest,
  toCompareRequest,
  toReviewRequest,
} from './components/compare-form-values';
import type { CompareFormValues } from './components/compare-form-values';
import { ContextPanel } from './components/context/ContextPanel';
import { DiffViewer } from './components/diff/DiffViewer';
import type { DiffMarker, DiffTarget } from './components/diff/DiffViewer';
import type { JumpTarget } from './components/review/FindingCard';
import { findingToMarkdown } from './components/review/finding-markdown';
import { ReviewPanel } from './components/review/ReviewPanel';
import type { ProviderInfo, ReadyFile } from './components/review/ReviewPanel';
import {
  createEntry,
  isSameContext,
  isSameRepository,
  mergeFolderEntries,
  toContextFiles,
  validateEntries,
} from './context/context-files';
import type { ContextFileEntry } from './context/context-files';
import type { GitLoadedChange } from './components/repo/GitPanel';
import { DISCOUNT_EXAMPLE } from './examples/discount-example';
import { useCompare } from './hooks/useCompare';
import { useContextCheck } from './hooks/useContextCheck';
import { providerLabel, useHealth } from './hooks/useHealth';
import { useInvestigations } from './hooks/useInvestigations';
import { prefersReducedMotion, useMediaQuery } from './hooks/useMediaQuery';
import { useProjectFolder, useRepositoryMap } from './hooks/useProjectFolder';
import { useReview } from './hooks/useReview';
import { ActionBar } from './layout/ActionBar';
import { StepNav } from './layout/StepNav';
import type { Step } from './layout/StepNav';
import { TopBar } from './layout/TopBar';
import { useTheme } from './theme/useTheme';
import { Button } from './ui/Button';
import { Callout } from './ui/Callout';
import { ToastProvider, useToast } from './ui/Toast';
import styles from './App.module.css';

/** Below this width, the diff and the review share one area with a view switch. */
const NARROW = '(max-width: 1279px)';
const MOBILE = '(max-width: 639px)';

type WorkspaceView = 'diff' | 'review';

/** Which findings are expanded / focused, scoped to one review so a new review starts fresh. */
interface FindingUi {
  reviewId: number;
  activeId: string | null;
  expanded: ReadonlySet<string>;
}

const scrollToSection = (id: string) => {
  document
    .getElementById(id)
    ?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
};

const samePath = (a: string | null | undefined, b: string | null | undefined) =>
  normalizeContextPath(a ?? '').toLowerCase() === normalizeContextPath(b ?? '').toLowerCase();

/**
 * Gutter dots for findings whose location (or a related location) is in the
 * changed file on screen (`file`; with several changed files, by path).
 */
function markersFor(
  result: ReviewResult | null,
  file: string | null,
  multi: boolean,
): DiffMarker[] {
  if (!result) return [];
  return result.findings.flatMap((finding) =>
    [
      { fileName: finding.fileName, location: finding.location },
      ...finding.related.map((related) => ({
        fileName: related.fileName,
        location: related.location,
      })),
    ].flatMap(({ fileName, location }) =>
      location.precision === 'exact' &&
      location.side !== 'context' &&
      (!multi || samePath(fileName, file))
        ? [
            {
              findingId: finding.id,
              title: finding.title,
              severity: finding.severity,
              side: location.side,
              line: location.startLine,
            },
          ]
        : [],
    ),
  );
}

/** The GitHub panel (Phase 7) is a separate chunk, loaded when the user opens it. */
const GitHubPanel = lazy(() =>
  import('./components/github/GitHubPanel').then((module) => ({ default: module.GitHubPanel })),
);

const isUserProvider = (value: string): value is UserProvider =>
  (USER_PROVIDERS as readonly string[]).includes(value);

const NO_CHANGE_SECRETS = { messages: [], blocked: false, needsConfirmation: false };

/**
 * The review (or context check) request: compared code, the other changed
 * files of a multi-file change, related files, and the repository map.
 */
function buildReviewRequest(
  compared: CompareRequest,
  extras: readonly ExtraChange[],
  entries: readonly ContextFileEntry[],
  map: RepositoryMap | null,
  focus: ReviewFocus = 'general',
  secretsConfirmed = false,
): ReviewRequest {
  const context = toContextFiles(entries);
  const request: ReviewRequest = {
    ...toReviewRequest(compared),
    ...(focus === 'security' ? { focus } : {}),
    ...(extras.length > 0 ? { additionalChanges: [...extras] } : {}),
    ...(context.length > 0 ? { context } : {}),
    ...(map ? { mode: 'repository' as const, repository: map } : {}),
  };
  return secretsConfirmed ? acknowledgeChangeSecrets(request) : request;
}

/**
 * Characters the repository map must leave free: related files, plus changed
 * versions beyond what a single-file review may send (the 270,000 total is shared).
 */
const mapReserve = (
  values: CompareFormValues,
  extras: readonly ExtraChange[],
  contextChars: number,
) =>
  contextChars +
  Math.max(
    0,
    values.original.length +
      values.modified.length +
      extraChars(extras) -
      2 * REVIEW_LIMITS.maxCharsPerVersion,
  );

/** Findings whose primary location is in `fileName`, for the diff file tabs. */
const countFindingsIn = (result: ReviewResult | null, fileName: string | null) =>
  result?.findings.filter((finding) => samePath(finding.fileName, fileName)).length ?? 0;

const contextCharsOf = (entries: readonly ContextFileEntry[]) =>
  entries.reduce((sum, entry) => sum + entry.content.length, 0);

function Workbench({ account }: { account: ReactNode }) {
  const notify = useToast();
  const { theme, toggle: toggleTheme } = useTheme();
  const health = useHealth();
  const isNarrow = useMediaQuery(NARROW);
  const isMobile = useMediaQuery(MOBILE);

  const [values, setValues] = useState<CompareFormValues>(EMPTY_FORM_VALUES);
  const [scrollResetKey, setScrollResetKey] = useState(0);
  const { state, compare } = useCompare();
  const { state: reviewState, review, reset: resetReview } = useReview();
  const [contextEntries, setContextEntries] = useState<ContextFileEntry[]>([]);
  const { state: checkState, check: checkContext } = useContextCheck();
  const folder = useProjectFolder(values);
  /** Other files of a multi-file change, loaded from Git or GitHub (Stage 8.3). */
  const [extraChanges, setExtraChanges] = useState<ExtraChange[]>([]);
  /** The changed file shown in the diff pane (null: the Step 1 file). */
  const [diffFile, setDiffFile] = useState<string | null>(null);
  /** What the AI review looks for (Stage 8.4). */
  const [focus, setFocus] = useState<ReviewFocus>('general');
  const credentials = useAiCredentials();
  const [keySettingsOpen, setKeySettingsOpen] = useState(false);
  /** The compared code whose possible secrets the user confirmed (ADR-054); a new comparison resets it. */
  const [secretsConfirmedFor, setSecretsConfirmedFor] = useState<CompareRequest | null>(null);
  const repositoryMap = useRepositoryMap(
    folder,
    mapReserve(values, extraChanges, contextCharsOf(contextEntries)),
  );
  const [addingRequested, setAddingRequested] = useState(false);
  const [gitHubOpen, setGitHubOpen] = useState(false);

  const [view, setView] = useState<WorkspaceView>('review');
  const [target, setTarget] = useState<DiffTarget | null>(null);
  const [peek, setPeek] = useState<{
    path: string;
    start: number | null;
    end: number | null;
  } | null>(null);
  const [findingUi, setFindingUi] = useState<FindingUi | null>(null);

  const currentRequest = toCompareRequest(values);
  const isStale =
    state.status === 'success' &&
    (!isSameRequest(state.request, currentRequest) || !isSameExtras(state.extras, extraChanges));
  const comparedExtras = state.status === 'success' ? state.extras : [];
  const multiFile = comparedExtras.length > 0;

  const contextValidation = validateEntries(contextEntries, values.fileName);
  const comparedRequest = state.status === 'success' ? state.request : null;
  const comparedExtrasOrNull = state.status === 'success' ? state.extras : null;
  const changeSecrets = useMemo(
    () =>
      comparedRequest
        ? scanChangeSecrets({
            ...toReviewRequest(comparedRequest),
            additionalChanges: [...(comparedExtrasOrNull ?? [])],
          })
        : NO_CHANGE_SECRETS,
    [comparedRequest, comparedExtrasOrNull],
  );
  const secretsConfirmed = comparedRequest !== null && secretsConfirmedFor === comparedRequest;
  /** The review (or context check) request for what is on screen. */
  const reviewRequest: ReviewRequest | null =
    state.status === 'success'
      ? buildReviewRequest(
          state.request,
          comparedExtras,
          contextEntries,
          repositoryMap,
          focus,
          secretsConfirmed,
        )
      : null;
  const changedPaths = [
    values.fileName,
    folder.analysis?.changedPath ?? '',
    ...extraChanges.map((change) => change.fileName),
  ];

  const checkBlockedReason =
    state.status !== 'success'
      ? 'Compare the two versions first.'
      : isStale
        ? 'Compare again: the code changed since the last comparison.'
        : !contextValidation.isValid
          ? 'Fix or remove the related files with problems first.'
          : null;
  const isCheckStale =
    checkState.status !== 'idle' &&
    // Edited code that has not been compared again makes the result describe old code.
    (isStale ||
      reviewRequest === null ||
      !isSameRequest(checkState.request, reviewRequest) ||
      !isSameContext(checkState.request.context, reviewRequest.context) ||
      !isSameRepository(checkState.request.repository, reviewRequest.repository));
  const isContextStale =
    reviewState.status === 'success' &&
    (!isSameContext(reviewState.request.context, reviewRequest?.context) ||
      !isSameRepository(reviewState.request.repository, reviewRequest?.repository) ||
      (reviewState.request.focus ?? 'general') !== focus);
  const freshCheck = checkState.status === 'success' && !isCheckStale ? checkState.summary : null;

  const reviewResult = reviewState.status === 'success' ? reviewState.result : null;
  const reviewId = reviewState.status === 'success' ? reviewState.reviewId : null;
  const {
    byFinding: investigations,
    investigate,
    cancel: cancelInvestigation,
  } = useInvestigations(reviewId);
  // A new review starts with its first finding open, without an effect.
  const ui = useMemo<FindingUi | null>(
    () =>
      reviewId === null
        ? null
        : findingUi?.reviewId === reviewId
          ? findingUi
          : {
              reviewId,
              activeId: null,
              expanded: new Set(reviewResult?.findings.slice(0, 1).map((f) => f.id)),
            },
    [reviewId, findingUi, reviewResult],
  );
  const shownFile =
    state.status === 'success' &&
    diffFile !== null &&
    comparedExtras.some((c) => c.fileName === diffFile)
      ? diffFile
      : null;
  const primaryName = state.status === 'success' ? state.result.fileName : null;
  const shownExtra = (() => {
    if (state.status !== 'success' || shownFile === null) return null;
    const index = comparedExtras.findIndex((change) => change.fileName === shownFile);
    const result = state.extraResults[index];
    const change = comparedExtras[index];
    return result && change ? { result, change } : null;
  })();
  const markers = useMemo(
    () => markersFor(isStale ? null : reviewResult, shownFile ?? primaryName, multiFile),
    [isStale, reviewResult, shownFile, primaryName, multiFile],
  );

  const serverAi = health.kind === 'online' ? (health.health.ai ?? null) : null;
  const userKeys = serverAi?.keySource === 'user';
  const provider: ProviderInfo | null = serverAi
    ? userKeys
      ? {
          // Bring Your Own Key (ADR-057): the user's key, if they added one.
          label: credentials ? PROVIDER_LABEL[credentials.provider] : 'your AI provider',
          model: credentials?.model ?? '',
          configured: credentials !== null,
          keySource: 'user',
        }
      : {
          label: providerLabel(serverAi.provider),
          model: serverAi.model,
          configured: serverAi.configured,
          keySource: 'server',
        }
    : null;
  const suggestedProvider =
    serverAi && isUserProvider(serverAi.provider)
      ? { provider: serverAi.provider, model: serverAi.model }
      : null;
  const openKeySettings = userKeys
    ? () => {
        setKeySettingsOpen(true);
      }
    : undefined;

  const relatedFiles: ReadyFile[] = contextEntries.map((entry) => {
    const path = normalizeContextPath(entry.path);
    const prepared = freshCheck?.files.find((file) => file.path === path);
    return {
      path,
      role: prepared?.role ?? null,
      sent: prepared ? prepared.inclusion !== 'excluded' : null,
    };
  });

  const canReview =
    state.status === 'success' &&
    state.result.hasChanges &&
    !isStale &&
    contextValidation.isValid &&
    reviewState.status !== 'loading';

  const updateUi = (change: (current: FindingUi) => FindingUi) => {
    if (ui) setFindingUi(change(ui));
  };

  const selectFinding = (id: string) => {
    updateUi((current) => ({
      ...current,
      activeId: id,
      expanded: new Set(current.expanded).add(id),
    }));
    setView('review');
  };

  const jump = (jumpTarget: JumpTarget, findingId: string) => {
    updateUi((current) => ({ ...current, activeId: findingId }));
    const { location } = jumpTarget;
    if (location.precision !== 'exact') return;
    if (location.side === 'context') {
      setPeek({
        path: jumpTarget.fileName ?? '',
        start: location.startLine,
        end: location.endLine,
      });
      return;
    }
    setView('diff');
    if (multiFile) {
      const extra = comparedExtras.find((change) => samePath(change.fileName, jumpTarget.fileName));
      setDiffFile(extra ? extra.fileName : null);
    }
    setTarget({
      side: location.side,
      start: location.startLine,
      end: location.endLine,
      nonce: Date.now(),
    });
    if (isNarrow) scrollToSection('step-review');
  };

  // j / k move between findings, as in many code review tools.
  const findings = reviewResult?.findings;
  const activeId = ui?.activeId ?? null;
  const onKey = useCallback(
    (event: KeyboardEvent) => {
      if (!findings || findings.length === 0) return;
      const typing =
        event.target instanceof HTMLElement &&
        (/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) || event.target.isContentEditable);
      if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== 'j' && event.key !== 'k') return;
      const index = findings.findIndex((finding) => finding.id === activeId);
      const next =
        findings[Math.min(findings.length - 1, Math.max(0, index + (event.key === 'j' ? 1 : -1)))];
      if (!next || !ui) return;
      setFindingUi({ ...ui, activeId: next.id, expanded: new Set(ui.expanded).add(next.id) });
    },
    [findings, activeId, ui],
  );
  useEffect(() => {
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [onKey]);

  const runCompare = () => {
    resetReview();
    setTarget(null);
    setDiffFile(null);
    compare(currentRequest, extraChanges);
    if (isNarrow) scrollToSection('step-review');
  };

  const startReview = () => {
    if (!reviewRequest) return;
    review(reviewRequest);
    setView('review');
  };

  /**
   * Adds files the AI asked to see from the project folder to Related files.
   * Returns the request for the follow-up (review or investigation) only when
   * every file was added cleanly; otherwise tells the user why and returns null,
   * so nothing is sent.
   */
  const addRequestedFiles = async (paths: readonly string[]): Promise<ReviewRequest | null> => {
    if (state.status !== 'success' || isStale) return null;
    const compared = state.request;
    setAddingRequested(true);
    let read;
    try {
      read = await folder.readFiles(paths);
    } catch {
      setAddingRequested(false);
      notify('The project folder is no longer available. Select it again under Related files.');
      return null;
    }
    setAddingRequested(false);
    const merged = mergeFolderEntries(contextEntries, read.added, changedPaths);
    const problems = [...read.problems, ...merged.skipped];
    const added = merged.entries.length - contextEntries.length;
    if (added > 0) setContextEntries(merged.entries);
    const problemText = problems.map((problem) => `${problem.path}: ${problem.reason}`).join('; ');
    if (added === 0) {
      notify(`No files were added. ${problemText}`);
      return null;
    }
    if (!validateEntries(merged.entries, values.fileName).isValid) {
      notify(
        'Files added. Confirm or fix the related files marked in Related files, then try again.',
      );
      scrollToSection('step-context');
      return null;
    }
    if (problems.length > 0) {
      notify(`Added ${added} of ${paths.length} files; nothing was sent. ${problemText}`);
      return null;
    }
    const map = folder.buildMap(CONTEXT_LIMITS.maxTotalChars - contextCharsOf(merged.entries));
    return buildReviewRequest(
      compared,
      state.status === 'success' ? state.extras : [],
      merged.entries,
      map,
      focus,
      secretsConfirmed,
    );
  };

  /** One click: add the files a review asked for, then review again (ADR-043). */
  const addRequestedAndReview = async (paths: readonly string[]) => {
    const request = await addRequestedFiles(paths);
    if (!request) return;
    review(request);
    setView('review');
    notify(`Added ${paths.length} ${paths.length === 1 ? 'file' : 'files'}; reviewing again.`);
  };

  /** One click: add the files an investigation asked for, then investigate that finding again. */
  const addRequestedAndInvestigate = async (finding: ReviewFinding, paths: readonly string[]) => {
    const request = await addRequestedFiles(paths);
    if (!request) return;
    investigate({ review: request, finding });
    notify(
      `Added ${paths.length} ${paths.length === 1 ? 'file' : 'files'}; investigating ${finding.id} again.`,
    );
  };

  /** Investigates a finding with exactly the code its review was given. */
  const investigateOne = (finding: ReviewFinding) => {
    if (reviewState.status !== 'success') return;
    investigate({ review: reviewState.request, finding });
  };

  const requestedBlockedReason =
    folder.analysis === null
      ? 'The project folder is no longer selected. Select it again under Related files.'
      : reviewState.status === 'loading'
        ? 'A review is running.'
        : null;

  /** A file's two versions from Git (Phase 6) or a GitHub pull request (Phase 7) become Step 1. */
  const loadFromGit = (change: GitLoadedChange) => {
    setExtraChanges([]);
    setValues({
      original: change.original,
      modified: change.modified,
      fileName: change.fileName,
      language: '',
    });
    setScrollResetKey((key) => key + 1);
    scrollToSection('step-code');
    notify(
      `Loaded ${change.fileName} (${change.label}) into Step 1.${
        change.possibleSecrets > 0 ? ' It may contain a secret: check it before reviewing.' : ''
      } Click Compare next.`,
    );
  };

  /**
   * Several changed files from Git or GitHub, reviewed together (Stage 8.3):
   * the first fills Step 1, the others join it.
   */
  const loadChangeSet = (changes: readonly GitLoadedChange[], label: string) => {
    const [first, ...rest] = changes;
    if (!first) return;
    setValues({
      original: first.original,
      modified: first.modified,
      fileName: first.fileName,
      language: '',
    });
    setExtraChanges(
      rest.slice(0, MAX_EXTRA_CHANGES).map((change) => ({
        fileName: change.fileName,
        original: change.original,
        modified: change.modified,
      })),
    );
    setScrollResetKey((key) => key + 1);
    scrollToSection('step-code');
    const secrets = changes.reduce((sum, change) => sum + change.possibleSecrets, 0);
    notify(
      `Loaded ${changes.length} changed files (${label}) to review together.${
        secrets > 0 ? ' Some may contain a secret: check them before reviewing.' : ''
      } Click Compare next.`,
    );
  };

  /** Files from a pull request join Related files like any other added file. */
  const addRelatedFromGitHub = (added: ContextFileEntry[]) => {
    const merged = mergeFolderEntries(contextEntries, added, changedPaths);
    if (merged.entries.length > contextEntries.length) setContextEntries(merged.entries);
    return merged.skipped;
  };

  const loadExample = () => {
    setValues({
      original: DISCOUNT_EXAMPLE.original,
      modified: DISCOUNT_EXAMPLE.modified,
      fileName: DISCOUNT_EXAMPLE.fileName,
      language: '',
    });
    setContextEntries(DISCOUNT_EXAMPLE.related.map((file) => createEntry(file.path, file.content)));
    setScrollResetKey((key) => key + 1);
    notify('Example loaded: a discount refactor and 4 related files. Click Compare next.');
  };

  const copyFinding = (finding: ReviewFinding) => {
    const investigation = investigations.get(finding.id);
    const text = findingToMarkdown(
      finding,
      investigation?.status === 'success' ? investigation.result : undefined,
    );
    if (!navigator.clipboard) {
      notify('Copying is not available in this browser.');
      return;
    }
    navigator.clipboard.writeText(text).then(
      () => {
        notify(`${finding.id} copied as Markdown`);
      },
      () => {
        notify('Could not copy to the clipboard.');
      },
    );
  };

  const canCompare =
    (values.original !== '' || values.modified !== '') && state.status !== 'loading';

  const steps: Step[] = [
    {
      target: 'step-code',
      label: 'Code',
      detail:
        state.status === 'success' && !isStale
          ? multiFile
            ? `${comparedExtras.length + 1} files`
            : `${state.result.fileName?.split('/').pop() ?? 'File'} · +${state.result.stats.additions} −${state.result.stats.deletions}`
          : isStale
            ? 'Changed since compare'
            : 'Paste two versions',
      state: state.status === 'success' && !isStale ? 'done' : 'current',
    },
    {
      target: 'step-context',
      label: 'Related files',
      detail:
        contextEntries.length === 0
          ? 'Optional'
          : !contextValidation.isValid
            ? 'Needs attention'
            : freshCheck
              ? `${freshCheck.totals.includedFiles} of ${freshCheck.totals.suppliedFiles} will be sent`
              : `${contextEntries.length} added`,
      state:
        contextEntries.length === 0
          ? 'optional'
          : freshCheck && contextValidation.isValid
            ? 'done'
            : 'current',
    },
    {
      target: 'step-review',
      label: 'AI review',
      detail:
        reviewState.status === 'success'
          ? reviewState.result.summary.totalFindings === 0
            ? 'No issues found'
            : `${reviewState.result.summary.totalFindings} findings`
          : reviewState.status === 'loading'
            ? 'Reviewing…'
            : reviewState.status === 'error'
              ? 'Needs attention'
              : state.status === 'success' && !isStale
                ? 'Ready'
                : 'Compare first',
      state:
        reviewState.status === 'success'
          ? 'done'
          : state.status === 'success' && !isStale
            ? 'current'
            : 'blocked',
    },
  ];

  let nextAction;
  let summary: string;
  if (state.status !== 'success' || isStale) {
    summary = isStale ? 'Code changed since the last compare' : 'Compare both versions to start';
    nextAction = (
      <Button
        variant="primary"
        size="sm"
        icon={<GitCompareArrows size={14} aria-hidden />}
        onClick={runCompare}
        disabled={!canCompare}
      >
        {isStale ? 'Compare again' : 'Compare'}
      </Button>
    );
  } else if (reviewState.status === 'loading') {
    summary = 'Reviewing the change…';
    nextAction = (
      <Button size="sm" onClick={resetReview}>
        Cancel review
      </Button>
    );
  } else if (reviewState.status === 'success') {
    const total = reviewState.result.summary.totalFindings;
    summary = total === 0 ? 'No issues found' : `${total} ${total === 1 ? 'finding' : 'findings'}`;
    nextAction = (
      <Button
        size="sm"
        onClick={() => {
          setView('review');
          scrollToSection('step-review');
        }}
      >
        View findings
      </Button>
    );
  } else if (reviewState.status === 'error' && reviewState.retryable) {
    summary = 'The review failed';
    nextAction = (
      <Button
        variant="primary"
        size="sm"
        icon={<RefreshCw size={14} aria-hidden />}
        onClick={startReview}
        disabled={!canReview}
      >
        Retry review
      </Button>
    );
  } else {
    summary = `${state.result.fileName?.split('/').pop() ?? 'Changed file'} · ${contextEntries.length} related ${contextEntries.length === 1 ? 'file' : 'files'}`;
    nextAction = (
      <Button
        variant="primary"
        size="sm"
        icon={<Sparkles size={14} aria-hidden />}
        onClick={startReview}
        disabled={!canReview}
      >
        Review with AI
      </Button>
    );
  }

  const peekContent =
    peek === null
      ? null
      : (contextEntries.find(
          (entry) =>
            normalizeContextPath(entry.path).toLowerCase() ===
            normalizeContextPath(peek.path).toLowerCase(),
        )?.content ?? null);

  return (
    <div className={styles.app} data-narrow={isNarrow}>
      <TopBar
        health={health}
        theme={theme}
        onToggleTheme={toggleTheme}
        credentials={credentials}
        onOpenKeySettings={openKeySettings}
        account={account}
      />
      {keySettingsOpen && (
        <ProviderSettings
          suggested={suggestedProvider}
          onClose={() => {
            setKeySettingsOpen(false);
          }}
        />
      )}
      <StepNav steps={steps} />

      <main className={styles.main}>
        <section id="step-code" className={styles.card} aria-label="Input">
          <CompareForm
            values={values}
            onChange={setValues}
            onReplace={(next) => {
              setValues(next);
              setScrollResetKey((key) => key + 1);
            }}
            onSubmit={runCompare}
            isComparing={state.status === 'loading'}
            onLoadExample={loadExample}
            scrollResetKey={scrollResetKey}
            onFileError={(message) => {
              notify(`File not loaded — ${message}`);
            }}
            gitHubOpen={gitHubOpen}
            onToggleGitHub={() => {
              setGitHubOpen((open) => !open);
            }}
          />
          <ChangeSetStrip
            primary={values.fileName}
            extras={extraChanges}
            onRemove={(fileName) => {
              setExtraChanges((current) =>
                current.filter((change) => change.fileName !== fileName),
              );
            }}
            onClear={() => {
              setExtraChanges([]);
            }}
          />
          {gitHubOpen && (
            <Suspense
              fallback={
                <p className={styles.loadingNote} role="status">
                  Loading GitHub…
                </p>
              }
            >
              <GitHubPanel
                onLoad={loadFromGit}
                onLoadMany={loadChangeSet}
                onAddRelated={addRelatedFromGitHub}
                onClose={() => {
                  setGitHubOpen(false);
                }}
              />
            </Suspense>
          )}
        </section>

        <div id="step-context" className={styles.card}>
          <ContextPanel
            entries={contextEntries}
            onChange={setContextEntries}
            validation={contextValidation}
            checkState={checkState}
            isCheckStale={isCheckStale}
            checkBlockedReason={checkBlockedReason}
            onCheck={() => {
              if (reviewRequest) checkContext(reviewRequest);
            }}
            onPreview={(entryId) => {
              const entry = contextEntries.find((candidate) => candidate.id === entryId);
              if (entry) setPeek({ path: entry.path, start: null, end: null });
            }}
            changedPaths={changedPaths}
            folder={folder}
            repositoryMap={repositoryMap}
            onLoadFromGit={loadFromGit}
            onLoadChangeSet={loadChangeSet}
          />
        </div>

        {state.status === 'error' && (
          <div role="alert">
            <Callout tone="danger" title="The comparison could not be completed">
              <p>Comparison failed: {state.message}</p>
            </Callout>
          </div>
        )}

        <div id="step-review" className={styles.workspaceWrap}>
          {state.status === 'success' ? (
            <>
              {isNarrow && (
                <div className={styles.viewSwitch} role="group" aria-label="Workspace view">
                  <button
                    type="button"
                    aria-pressed={view === 'diff'}
                    onClick={() => {
                      setView('diff');
                    }}
                  >
                    Diff
                    <span className={styles.viewCount}>
                      +{state.result.stats.additions} −{state.result.stats.deletions}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={view === 'review'}
                    onClick={() => {
                      setView('review');
                    }}
                  >
                    AI review
                    {reviewResult && reviewResult.summary.totalFindings > 0 && (
                      <span className={`${styles.viewCount} ${styles.viewCountAlert}`}>
                        {reviewResult.summary.totalFindings}
                      </span>
                    )}
                  </button>
                </div>
              )}
              <div className={styles.workspace} data-view={isNarrow ? view : 'both'}>
                <section
                  className={`${styles.card} ${styles.pane} ${styles.diffPane}`}
                  data-files={multiFile ? 'multi' : 'single'}
                  aria-label="Comparison result"
                >
                  {multiFile && (
                    <DiffFileTabs
                      files={[
                        {
                          key: null,
                          label: state.result.fileName ?? 'Step 1 file',
                          result: state.result,
                          findings: countFindingsIn(reviewResult, state.result.fileName),
                        },
                        ...comparedExtras.flatMap((change, index) => {
                          const result = state.extraResults[index];
                          return result
                            ? [
                                {
                                  key: change.fileName,
                                  label: change.fileName,
                                  result,
                                  findings: countFindingsIn(reviewResult, change.fileName),
                                },
                              ]
                            : [];
                        }),
                      ]}
                      active={shownFile}
                      onSelect={(key) => {
                        setDiffFile(key);
                        setTarget(null);
                      }}
                    />
                  )}
                  <DiffViewer
                    key={shownFile ?? ''}
                    result={shownExtra?.result ?? state.result}
                    originalText={shownExtra?.change.original ?? state.request.original}
                    modifiedText={shownExtra?.change.modified ?? state.request.modified}
                    isStale={isStale}
                    forceUnified={isMobile}
                    markers={markers}
                    activeFindingId={activeId}
                    target={target}
                    onSelectFinding={selectFinding}
                  />
                </section>
                <div className={`${styles.card} ${styles.pane} ${styles.reviewPane}`}>
                  <ReviewPanel
                    request={reviewRequest ?? toReviewRequest(state.request)}
                    hasChanges={state.result.hasChanges}
                    isStale={isStale}
                    state={reviewState}
                    provider={provider}
                    relatedFiles={relatedFiles}
                    onOpenKeySettings={openKeySettings}
                    changeSecrets={changeSecrets}
                    changeSecretsConfirmed={secretsConfirmed}
                    onConfirmChangeSecrets={(confirmed) => {
                      setSecretsConfirmedFor(confirmed ? comparedRequest : null);
                    }}
                    contextBlockedReason={
                      contextValidation.isValid
                        ? null
                        : 'Fix or remove the related files with problems before reviewing.'
                    }
                    isContextStale={isContextStale}
                    focus={focus}
                    onFocusChange={setFocus}
                    activeFindingId={activeId}
                    expandedIds={ui?.expanded ?? new Set()}
                    onToggleFinding={(id) => {
                      updateUi((current) => {
                        const expanded = new Set(current.expanded);
                        if (expanded.has(id)) expanded.delete(id);
                        else expanded.add(id);
                        return { ...current, activeId: id, expanded };
                      });
                    }}
                    onExpandAll={(ids) => {
                      updateUi((current) => ({ ...current, expanded: new Set(ids) }));
                    }}
                    onJump={jump}
                    onCopyFinding={copyFinding}
                    onReview={startReview}
                    onCancel={resetReview}
                    onAddRequested={(paths) => void addRequestedAndReview(paths)}
                    requestedBlockedReason={requestedBlockedReason}
                    isAddingRequested={addingRequested}
                    investigations={investigations}
                    onInvestigate={investigateOne}
                    onCancelInvestigation={cancelInvestigation}
                    onAddRequestedForFinding={(finding, paths) =>
                      void addRequestedAndInvestigate(finding, paths)
                    }
                  />
                </div>
              </div>
            </>
          ) : (
            <section className={`${styles.card} ${styles.hero}`} aria-label="Getting started">
              <div className={styles.heroIcon}>
                {state.status === 'loading' ? (
                  <GitCompareArrows size={24} aria-hidden />
                ) : (
                  <Sparkles size={24} aria-hidden />
                )}
              </div>
              <h2>
                {state.status === 'loading'
                  ? 'Comparing the two versions…'
                  : 'Review a code change in three steps'}
              </h2>
              <ol className={styles.heroSteps}>
                <li>
                  <strong>Paste both versions</strong>
                  <span>The original and modified code of one file.</span>
                </li>
                <li>
                  <strong>Add related files</strong>
                  <span>Optional: callers, types, and tests.</span>
                </li>
                <li>
                  <strong>Review with AI</strong>
                  <span>Evidence-backed findings linked to the code.</span>
                </li>
              </ol>
              {state.status !== 'loading' && (
                <Button
                  variant="primary"
                  icon={<WandSparkles size={16} aria-hidden />}
                  onClick={loadExample}
                >
                  Try an example
                </Button>
              )}
            </section>
          )}
        </div>
      </main>

      {isNarrow && <ActionBar summary={summary} action={nextAction} />}

      {peek && (
        <CodePeek
          path={peek.path}
          content={peekContent}
          start={peek.start}
          end={peek.end}
          onClose={() => {
            setPeek(null);
          }}
        />
      )}
    </div>
  );
}

/** The reviewer. `account` is the signed-in user's menu (absent in local mode and tests). */
export function App({ account }: { account?: ReactNode } = {}) {
  return (
    <ToastProvider>
      <Workbench account={account} />
    </ToastProvider>
  );
}
