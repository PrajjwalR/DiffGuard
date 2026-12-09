import { CONTEXT_LIMITS, estimateTokens, SECRET_SCAN_DISCLAIMER } from '@ai-code-reviewer/shared';
import type { RepositoryMap } from '@ai-code-reviewer/shared';
import {
  buildFileTree,
  defaultSelection,
  EXCLUSION_LABEL,
  lockedSelectable,
  selectionTotals,
  toggleSelection,
} from '@ai-code-reviewer/repo-scan';
import type { ExclusionReason, SelectionTotals } from '@ai-code-reviewer/repo-scan';
import { useMemo, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { FolderOpen, ListPlus, ShieldAlert } from 'lucide-react';
import { Button } from '../../ui/Button';
import { Callout } from '../../ui/Callout';
import { Meter } from '../../ui/Meter';
import { FileTree, IN_REVIEW_LABEL } from './FileTree';
import { GitPanel } from './GitPanel';
import type { GitLoadedChange } from './GitPanel';
import { RepositoryMapCard } from './RepositoryMapCard';
import { SuggestedFiles } from './SuggestedFiles';
import { entryKey } from '../../context/context-files';
import type { ContextFileEntry } from '../../context/context-files';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import type { FolderAnalysis, ProjectFolder } from '../../hooks/useProjectFolder';
import type { FolderReadResult } from '../../repo/read-for-review';
import {
  folderFromDrop,
  fromFolderInput,
  pickDirectory,
  supportsDirectoryPicker,
  supportsFolderInput,
} from '../../repo/folder-access';
import { formatNumber } from '../../format';
import styles from './FolderPanel.module.css';

const word = (count: number, singular: string, pluralForm: string) =>
  count === 1 ? singular : pluralForm;

/** What the review context already holds, from either mode. */
interface ReviewUsage {
  files: number;
  chars: number;
}

function SelectionBar({
  totals,
  inReview,
  selectableCount,
  adding,
  onSelectAll,
  onClear,
  onAdd,
}: {
  totals: SelectionTotals;
  inReview: ReviewUsage;
  selectableCount: number;
  adding: boolean;
  onSelectAll: () => void;
  onClear: () => void;
  onAdd: () => void;
}) {
  const files = inReview.files + totals.files;
  const chars = inReview.chars + totals.chars;
  const overFiles = files > CONTEXT_LIMITS.maxFiles;
  const overChars = chars > CONTEXT_LIMITS.maxTotalChars;
  const over = overFiles || overChars;
  return (
    <div className={styles.selection} aria-label="Selected files" role="group">
      <div className={styles.selectionStats} aria-live="polite">
        <p className={over ? styles.over : undefined}>
          <strong>{formatNumber(totals.files)}</strong> {word(totals.files, 'file', 'files')}{' '}
          selected
          {inReview.files > 0 && ` + ${formatNumber(inReview.files)} already in the review`} ·{' '}
          {formatNumber(files)} / {CONTEXT_LIMITS.maxFiles} files · {formatNumber(chars)} /{' '}
          {formatNumber(CONTEXT_LIMITS.maxTotalChars)} characters · ≈{' '}
          {formatNumber(estimateTokens(chars))} tokens (estimated)
        </p>
        <Meter value={chars} max={CONTEXT_LIMITS.maxTotalChars} width={180} />
      </div>
      <div className={styles.selectionActions}>
        <Button
          size="sm"
          variant="primary"
          icon={<ListPlus size={14} aria-hidden />}
          onClick={onAdd}
          disabled={totals.files === 0 || over || adding}
        >
          {adding
            ? 'Adding…'
            : `Add ${totals.files > 0 ? `${formatNumber(totals.files)} ` : ''}${word(totals.files, 'file', 'files')} to the review`}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={onSelectAll}
          disabled={selectableCount === 0 || totals.files === selectableCount}
        >
          Select all {formatNumber(selectableCount)}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClear} disabled={totals.files === 0}>
          Clear selection
        </Button>
      </div>
      {overFiles && (
        <p className={styles.over}>
          A review can include at most {CONTEXT_LIMITS.maxFiles} related files. Deselect{' '}
          {formatNumber(files - CONTEXT_LIMITS.maxFiles)}.
        </p>
      )}
      {overChars && (
        <p className={styles.over}>
          Related files may total at most {formatNumber(CONTEXT_LIMITS.maxTotalChars)} characters.
          Deselect about {formatNumber(chars - CONTEXT_LIMITS.maxTotalChars)} characters.
        </p>
      )}
      {totals.possibleSecrets > 0 && (
        <p className={styles.warn}>
          {totals.possibleSecrets} selected {word(totals.possibleSecrets, 'file has', 'files have')}{' '}
          possible secrets: each will need your confirmation before it can be sent.
        </p>
      )}
      <p className={styles.muted}>
        Adding copies the selected files into Related files below. Nothing is sent until you click
        Review with AI, and then only to the configured AI provider.
      </p>
    </div>
  );
}

type AddOutcome =
  | { kind: 'added'; count: number; problems: { path: string; reason: string }[] }
  | { kind: 'error'; message: string };

interface ScanSummaryProps {
  analysis: FolderAnalysis;
  folder: ProjectFolder;
  entries: readonly ContextFileEntry[];
  repositoryMap: RepositoryMap | null;
  /** Adds files to the review context; returns the paths it skipped, with reasons. */
  onAddFiles: (entries: ContextFileEntry[]) => { path: string; reason: string }[];
  /** Puts a file's two versions from Git into Step 1. */
  onLoadFromGit: (change: GitLoadedChange) => void;
  /** Puts several changed files from Git into Step 1, reviewed together. */
  onLoadChangeSet: (changes: readonly GitLoadedChange[], label: string) => void;
}

function ScanSummary({
  analysis,
  folder,
  entries,
  repositoryMap,
  onAddFiles,
  onLoadFromGit,
  onLoadChangeSet,
}: ScanSummaryProps) {
  const { result, graph, match, changedPath, suggestions } = analysis;
  const tree = useMemo(() => buildFileTree(result), [result]);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [appliedFor, setAppliedFor] = useState<string | null>(null);
  /** The last automatic selection; replaced for a new changed file only if the user kept it. */
  const [autoSelected, setAutoSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [adding, setAdding] = useState(false);
  const [outcome, setOutcome] = useState<AddOutcome | null>(null);

  // Files already in the review, and the changed file itself, cannot be selected.
  const inReviewKeys = useMemo(
    () => new Set(entries.map((entry) => entryKey(entry.path))),
    [entries],
  );
  const locked = useMemo(() => {
    const map = new Map<string, string>();
    for (const file of result.files) {
      if (inReviewKeys.has(file.path.toLowerCase())) map.set(file.path, IN_REVIEW_LABEL);
    }
    if (changedPath) map.set(changedPath, 'Changed file');
    return map;
  }, [result, inReviewKeys, changedPath]);
  const lockedSet = useMemo(() => new Set(locked.keys()), [locked]);
  const inReview: ReviewUsage = {
    files: entries.length,
    chars: entries.reduce((sum, entry) => sum + entry.content.length, 0),
  };

  const suggestedSelection = () =>
    suggestions
      ? defaultSelection(
          suggestions.suggestions,
          { usedFiles: inReview.files, usedChars: inReview.chars },
          (path) => lockedSet.has(path),
        )
      : [];

  // Select the suggestions once per changed file. A selection the user changed is kept.
  if (suggestions && appliedFor !== suggestions.changedPath) {
    setAppliedFor(suggestions.changedPath);
    const untouched =
      selected.size === 0 ||
      (selected.size === autoSelected.size &&
        [...selected].every((path) => autoSelected.has(path)));
    if (untouched) {
      const next = new Set(suggestedSelection());
      setSelected(next);
      setAutoSelected(next);
    }
  }

  // A file that becomes locked (added, or now the changed file) leaves the selection.
  const effectiveSelected = useMemo(() => {
    if (![...selected].some((path) => lockedSet.has(path))) return selected;
    return new Set([...selected].filter((path) => !lockedSet.has(path)));
  }, [selected, lockedSet]);
  const totals = useMemo(() => selectionTotals(tree, effectiveSelected), [tree, effectiveSelected]);

  const toggle = (path: string) => {
    setOutcome(null);
    setSelected((current) => toggleSelection(tree, current, path, lockedSet));
  };

  const add = async () => {
    const paths = [...effectiveSelected];
    if (paths.length === 0) return;
    setAdding(true);
    setOutcome(null);
    let read: FolderReadResult;
    try {
      read = await folder.readFiles(paths);
    } catch {
      setAdding(false);
      setOutcome({
        kind: 'error',
        message: 'The folder is no longer available. Select it again to add files.',
      });
      return;
    }
    const { added, problems } = read;
    problems.push(...onAddFiles(added));
    const skipped = new Set(problems.map((problem) => problem.path));
    setSelected((current) => new Set([...current].filter((path) => skipped.has(path))));
    setAdding(false);
    setOutcome({
      kind: 'added',
      count: added.filter((entry) => !skipped.has(entry.path)).length,
      problems,
    });
  };

  const chars = result.files.reduce((sum, file) => sum + file.chars, 0);
  const blocked = result.files.filter((file) =>
    file.secrets.some((finding) => finding.confidence === 'high'),
  );
  const flagged = result.files.filter(
    (file) =>
      file.secrets.length > 0 && file.secrets.every((finding) => finding.confidence === 'possible'),
  );
  const tooLong = result.files.filter((file) => file.overContextLimit).length;
  const reasonCounts = new Map<ExclusionReason, number>();
  for (const entry of result.excluded) {
    reasonCounts.set(entry.reason, (reasonCounts.get(entry.reason) ?? 0) + 1);
  }
  return (
    <div className={styles.summary} aria-label="Folder scan result">
      <div className={styles.summaryHead}>
        <p className={styles.folderName}>
          <FolderOpen size={16} aria-hidden /> {result.rootName}
        </p>
        <Button size="sm" variant="ghost" onClick={folder.clear}>
          Clear folder
        </Button>
      </div>

      <p>
        <strong>{formatNumber(result.files.length)}</strong>{' '}
        {word(result.files.length, 'file', 'files')} can be analyzed · {formatNumber(chars)}{' '}
        characters (≈ {formatNumber(estimateTokens(chars))} tokens, estimated)
        {tooLong > 0 &&
          ` · ${tooLong} over ${formatNumber(CONTEXT_LIMITS.maxCharsPerFile)} characters (cannot be sent whole)`}
      </p>
      <p className={styles.muted}>
        <strong>{formatNumber(result.excluded.length)}</strong> excluded{' '}
        {word(result.excluded.length, 'item', 'items')}, never read
        {result.gitignoreFiles > 0 &&
          ` · ${result.gitignoreFiles} .gitignore ${word(result.gitignoreFiles, 'file', 'files')} applied`}
        {reasonCounts.size > 0 &&
          `: ${[...reasonCounts]
            .map(([reason, count]) => `${EXCLUSION_LABEL[reason]} ${formatNumber(count)}`)
            .join(' · ')}`}
      </p>

      {folder.git && result.excluded.some((entry) => entry.path === '.git') && (
        <GitPanel git={folder.git} onLoad={onLoadFromGit} onLoadMany={onLoadChangeSet} />
      )}

      {result.truncated && (
        <Callout tone="warning" title="Scan limits reached">
          Very large folder: some files were not looked at. Select a smaller folder (for example one
          package of a monorepo) for complete results.
        </Callout>
      )}

      {blocked.length > 0 && (
        <Callout
          tone="danger"
          title={`${blocked.length} ${word(blocked.length, 'file', 'files')} blocked: credentials found`}
        >
          <ul className={styles.secretList}>
            {blocked.map((file) => (
              <li key={file.path}>
                <strong>{file.path}</strong>:{' '}
                {file.secrets
                  .filter((finding) => finding.confidence === 'high')
                  .map((finding) => `${finding.label} (line ${finding.line})`)
                  .join(', ')}
              </li>
            ))}
          </ul>
          <p>These files can never be selected or sent to the AI provider.</p>
        </Callout>
      )}
      {flagged.length > 0 && (
        <Callout
          tone="warning"
          title={`${flagged.length} ${word(flagged.length, 'file', 'files')} with possible secrets`}
        >
          <ul className={styles.secretList}>
            {flagged.map((file) => (
              <li key={file.path}>
                <strong>{file.path}</strong>:{' '}
                {file.secrets
                  .map((finding) => `${finding.label} (line ${finding.line})`)
                  .join(', ')}
              </li>
            ))}
          </ul>
          <p>You will have to confirm each one is not a real secret before it can be sent.</p>
        </Callout>
      )}
      {(blocked.length > 0 || flagged.length > 0) && (
        <p className={styles.muted}>{SECRET_SCAN_DISCLAIMER}</p>
      )}

      <SuggestedFiles
        graph={graph}
        match={match}
        changedPath={changedPath}
        chosen={analysis.chosen}
        result={suggestions}
        selected={effectiveSelected}
        locked={locked}
        onToggle={toggle}
        onChooseChanged={(path) => {
          setOutcome(null);
          folder.chooseChanged(path);
        }}
        onUseSuggestions={() => {
          setOutcome(null);
          const next = new Set(suggestedSelection());
          setSelected(next);
          setAutoSelected(next);
        }}
      />

      {changedPath && (
        <RepositoryMapCard
          map={repositoryMap}
          include={folder.includeMap}
          onIncludeChange={folder.setIncludeMap}
          contextChars={inReview.chars}
        />
      )}

      <SelectionBar
        totals={totals}
        inReview={inReview}
        selectableCount={tree.root.selectableCount - lockedSelectable(tree, lockedSet).size}
        adding={adding}
        onAdd={() => void add()}
        onSelectAll={() => {
          setOutcome(null);
          setSelected(toggleSelection(tree, new Set(), '', lockedSet));
        }}
        onClear={() => {
          setOutcome(null);
          setSelected(new Set());
        }}
      />
      {outcome?.kind === 'error' && (
        <Callout tone="danger" role="alert">
          {outcome.message}
        </Callout>
      )}
      {outcome?.kind === 'added' && (
        <div role="status" className={styles.addResult}>
          {outcome.count > 0 && (
            <p>
              <strong>
                Added {formatNumber(outcome.count)} {word(outcome.count, 'file', 'files')} to the
                review.
              </strong>{' '}
              {word(outcome.count, 'It is', 'They are')} listed under Related files below.
            </p>
          )}
          {outcome.problems.length > 0 && (
            <>
              <p className={styles.over}>
                {outcome.problems.length} {word(outcome.problems.length, 'file was', 'files were')}{' '}
                not added:
              </p>
              <ul className={styles.secretList}>
                {outcome.problems.map((problem) => (
                  <li key={problem.path}>
                    <strong>{problem.path}</strong>: {problem.reason}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      <FileTree
        tree={tree}
        selected={effectiveSelected}
        locked={locked}
        onToggle={toggle}
        onSelectPaths={(paths) => {
          setOutcome(null);
          setSelected(
            (current) => new Set([...current, ...paths.filter((path) => !lockedSet.has(path))]),
          );
        }}
      />
    </div>
  );
}

/**
 * Project folder mode (preview): the user selects a folder, it is scanned in a
 * background worker in the browser, and the result shows what could be
 * analyzed, what was excluded and why, and which files relate to the change.
 * Nothing is uploaded; files the user adds join the related files, and a map of related
 * paths goes with the review unless the user turns it off.
 */
interface FolderPanelProps {
  folder: ProjectFolder;
  entries: readonly ContextFileEntry[];
  repositoryMap: RepositoryMap | null;
  onAddFiles: ScanSummaryProps['onAddFiles'];
  onLoadFromGit: ScanSummaryProps['onLoadFromGit'];
  onLoadChangeSet: ScanSummaryProps['onLoadChangeSet'];
}

export function FolderPanel({
  folder,
  entries,
  repositoryMap,
  onAddFiles,
  onLoadFromGit,
  onLoadChangeSet,
}: FolderPanelProps) {
  const { state, start, cancel, fail } = folder;
  const [isDragging, setIsDragging] = useState(false);
  const folderInput = useRef<HTMLInputElement>(null);
  const isNarrow = useMediaQuery('(max-width: 639px)');
  const canPick = supportsDirectoryPicker();
  const canUseInput = supportsFolderInput();

  if (isNarrow || (!canPick && !canUseInput)) {
    return (
      <Callout tone="info" title="Project folders need a desktop browser">
        Selecting a project folder works in desktop Chrome, Edge, Firefox, and Safari. On this
        device, add related files one by one with “Add files manually”.
      </Callout>
    );
  }

  const choose = async () => {
    if (!canPick) {
      folderInput.current?.click();
      return;
    }
    try {
      const source = await pickDirectory();
      if (source) start(source);
    } catch {
      fail('The browser did not allow access to that folder. Try again or choose another folder.');
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setIsDragging(false);
    const dropped = folderFromDrop(event.dataTransfer);
    if ('error' in dropped) {
      fail(dropped.error);
      return;
    }
    dropped.then(
      (source) => {
        if ('error' in source) fail(source.error);
        else start(source);
      },
      () => {
        fail('The dropped folder could not be read. Try selecting it instead.');
      },
    );
  };

  const scanning = state.status === 'scanning';

  return (
    <div className={styles.panel}>
      <div
        className={styles.dropZone}
        data-dragging={isDragging}
        data-testid="folder-drop-zone"
        onDragOver={(event) => {
          event.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => {
          setIsDragging(false);
        }}
        onDrop={onDrop}
      >
        <FolderOpen size={18} aria-hidden />
        <span>Drop a project folder here, or</span>
        <Button
          size="sm"
          icon={<FolderOpen size={14} aria-hidden />}
          onClick={() => void choose()}
          disabled={scanning}
        >
          Select folder
        </Button>
        <input
          ref={folderInput}
          type="file"
          multiple
          hidden
          aria-label="Choose a project folder"
          {...{ webkitdirectory: '' }}
          onChange={(event) => {
            const source = fromFolderInput(event.target.files ?? []);
            event.target.value = '';
            if (source) start(source);
          }}
        />
      </div>

      <div className={styles.privacy}>
        <ShieldAlert size={15} aria-hidden />
        <div>
          <p>
            The folder is scanned, and related files are found, here in your browser. Nothing is
            uploaded, and access ends when you clear the folder or leave the page. Only the files
            you add to the review, plus a map of related file paths (no contents; you can turn it
            off), are sent to the configured AI provider, and only when you click Review with AI.
          </p>
          <p className={styles.muted}>
            Never read: .git (unless you click Read Git history: then only Git data, read-only),
            node_modules, build output, .env files, keys and credentials, lockfiles, binaries, and
            anything in .gitignore.
            {!canPick &&
              ' Your browser may ask to “upload” the files: that only lets this page read them locally.'}
          </p>
        </div>
      </div>

      {scanning && (
        <div className={styles.progress} role="status">
          <span>
            Scanning…{' '}
            {state.progress
              ? `${formatNumber(state.progress.entries)} items looked at · ${formatNumber(state.progress.files)} files found`
              : 'listing the folder'}
          </span>
          <Button size="sm" variant="ghost" onClick={cancel}>
            Cancel
          </Button>
        </div>
      )}
      {state.status === 'cancelled' && (
        <p className={styles.muted} role="status">
          Scan cancelled. Nothing from the folder was kept.
        </p>
      )}
      {state.status === 'error' && (
        <Callout tone="danger" role="alert">
          {state.message}
        </Callout>
      )}
      {folder.analysis && (
        <ScanSummary
          key={folder.analysis.scanId}
          analysis={folder.analysis}
          folder={folder}
          entries={entries}
          repositoryMap={repositoryMap}
          onAddFiles={onAddFiles}
          onLoadFromGit={onLoadFromGit}
          onLoadChangeSet={onLoadChangeSet}
        />
      )}
    </div>
  );
}
