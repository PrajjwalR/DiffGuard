import {
  CONTEXT_LIMITS,
  countLines,
  detectLanguage,
  normalizeContextPath,
  SECRET_SCAN_DISCLAIMER,
} from '@ai-code-reviewer/shared';
import type { PreparedContextFile, RepositoryMap } from '@ai-code-reviewer/shared';
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import {
  Braces,
  ClipboardPaste,
  Eye,
  FileCode,
  FileSearch,
  FileText,
  FlaskConical,
  Upload,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Button, IconButton } from '../../ui/Button';
import { Meter } from '../../ui/Meter';
import { SegmentedControl } from '../../ui/SegmentedControl';
import {
  CONTEXT_FILE_ACCEPT,
  createEntry,
  mergeFolderEntries,
  possibleSecrets,
  readContextFile,
} from '../../context/context-files';
import type {
  ContextFileEntry,
  ContextValidation,
  RejectedFile,
} from '../../context/context-files';
import type { ContextCheckState } from '../../hooks/useContextCheck';
import type { ProjectFolder } from '../../hooks/useProjectFolder';
import type { GitLoadedChange } from '../repo/GitPanel';
import { INCLUSION_LABEL, ROLE_LABEL } from './context-labels';
import styles from './ContextPanel.module.css';
import { formatNumber } from '../../format';

/** Project folder mode is a separate chunk, loaded when the user first opens it. */
const FolderPanel = lazy(() =>
  import('../repo/FolderPanel').then((module) => ({ default: module.FolderPanel })),
);

interface ContextPanelProps {
  entries: readonly ContextFileEntry[];
  onChange: (entries: ContextFileEntry[]) => void;
  validation: ContextValidation;
  checkState: ContextCheckState;
  /** The files or comparison changed since the last check. */
  isCheckStale: boolean;
  /** Why "Check context" is unavailable, or null when it can run. */
  checkBlockedReason: string | null;
  onCheck: () => void;
  /** Opens a read-only preview of a related file (by entry id). */
  onPreview: (entryId: string) => void;
  /** The changed file's names (Step 1, and its path in the folder): never added as context. */
  changedPaths: readonly string[];
  /** The selected project folder and its analysis (project folder mode). */
  folder: ProjectFolder;
  /** The repository map the review would send, or null. */
  repositoryMap: RepositoryMap | null;
  /** Puts a file's two versions from the folder's Git history into Step 1. */
  onLoadFromGit: (change: GitLoadedChange) => void;
  /** Puts several changed files from Git into Step 1, reviewed together (Stage 8.3). */
  onLoadChangeSet: (changes: readonly GitLoadedChange[], label: string) => void;
}

function PasteForm({
  onAdd,
  onCancel,
}: {
  onAdd: (path: string, content: string) => void;
  onCancel: () => void;
}) {
  const [path, setPath] = useState('');
  const [content, setContent] = useState('');
  const pathId = useId();
  const contentId = useId();
  return (
    <div className={styles.paste} role="group" aria-label="Paste a related file">
      <label htmlFor={pathId} className={styles.label}>
        File path
      </label>
      <input
        id={pathId}
        className={styles.input}
        value={path}
        onChange={(event) => {
          setPath(event.target.value);
        }}
        placeholder="src/cart.ts"
        maxLength={CONTEXT_LIMITS.maxPathLength}
        autoComplete="off"
      />
      <label htmlFor={contentId} className={styles.label}>
        File content
      </label>
      <textarea
        id={contentId}
        className={styles.code}
        value={content}
        onChange={(event) => {
          setContent(event.target.value);
        }}
        spellCheck={false}
      />
      <div className={styles.row}>
        <Button
          variant="primary"
          size="sm"
          disabled={path.trim() === '' || content.trim() === ''}
          onClick={() => {
            onAdd(path, content);
          }}
        >
          Add pasted file
        </Button>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/**
 * Explicit override for "possible secret" findings. High-confidence findings
 * (private keys, provider tokens) have no override and block the file.
 */
function SecretOverride({
  entry,
  onToggle,
}: {
  entry: ContextFileEntry;
  onToggle: (acknowledged: boolean) => void;
}) {
  const blocked = entry.secrets.some((finding) => finding.confidence === 'high');
  if (blocked) {
    return <p className={styles.secretNote}>{SECRET_SCAN_DISCLAIMER}</p>;
  }
  const lines = possibleSecrets(entry).map((finding) => finding.line);
  return (
    <div className={styles.secretOverride}>
      <label className={styles.checkboxLabel}>
        <input
          type="checkbox"
          checked={entry.secretsAcknowledged}
          onChange={(event) => {
            onToggle(event.target.checked);
          }}
        />
        I checked {lines.length === 1 ? `line ${lines[0]}` : `lines ${lines.join(', ')}`}: this is
        not a real secret. Send the file to the AI provider.
      </label>
      <p className={styles.secretNote}>{SECRET_SCAN_DISCLAIMER}</p>
    </div>
  );
}

const ROLE_ICON: Readonly<Record<PreparedContextFile['role'], LucideIcon>> = {
  source: FileCode,
  test: FlaskConical,
  types: Braces,
  other: FileText,
};

function PreparedStatus({ prepared }: { prepared: PreparedContextFile }) {
  return (
    <p className={styles.prepared} data-inclusion={prepared.inclusion}>
      <strong>{INCLUSION_LABEL[prepared.inclusion]}</strong> · {ROLE_LABEL[prepared.role]} ·{' '}
      {prepared.reason}
    </p>
  );
}

/**
 * Lets the user explicitly choose related files (callers, types, tests) to
 * include in a review: file picker, drag and drop, or paste. Files are read in
 * the browser; nothing is accessed without the user's action.
 */
export function ContextPanel({
  entries,
  onChange,
  validation,
  checkState,
  isCheckStale,
  checkBlockedReason,
  onCheck,
  onPreview,
  changedPaths,
  folder,
  repositoryMap,
  onLoadFromGit,
  onLoadChangeSet,
}: ContextPanelProps) {
  const [rejected, setRejected] = useState<RejectedFile[]>([]);
  const [isPasting, setIsPasting] = useState(false);
  // Manual stays the default; project folder mode is optional.
  const [mode, setMode] = useState<'manual' | 'folder'>('manual');
  const [folderOpened, setFolderOpened] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  // Reading files is async: always append to the latest list, so overlapping adds
  // (two quick drops, or a paste while large files load) never drop each other.
  const latestEntries = useRef(entries);
  useEffect(() => {
    latestEntries.current = entries;
  }, [entries]);

  const addFiles = async (files: readonly File[]) => {
    const results = await Promise.all(files.map(readContextFile));
    const added: ContextFileEntry[] = [];
    const failures: RejectedFile[] = [];
    for (const result of results) {
      if (result.ok) added.push(createEntry(result.path, result.content));
      else failures.push(result.rejected);
    }
    const current = latestEntries.current;
    const room = CONTEXT_LIMITS.maxFiles - current.length;
    for (const extra of added.splice(Math.max(0, room))) {
      failures.push({
        name: extra.path,
        reason: `Limit of ${CONTEXT_LIMITS.maxFiles} files reached`,
      });
    }
    setRejected(failures);
    if (added.length > 0) {
      const next = [...current, ...added];
      latestEntries.current = next;
      onChange(next);
    }
  };

  /**
   * Files the user chose in project folder mode. Duplicates, the changed file,
   * and anything over the limits are skipped and reported, never trimmed.
   */
  const addFromFolder = (added: ContextFileEntry[]) => {
    const merged = mergeFolderEntries(latestEntries.current, added, changedPaths);
    if (merged.entries.length > latestEntries.current.length) {
      latestEntries.current = merged.entries;
      onChange(merged.entries);
    }
    return merged.skipped;
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setIsDragging(false);
    void addFiles([...event.dataTransfer.files]);
  };

  const prepared = checkState.status === 'success' && !isCheckStale ? checkState.summary : null;
  const preparedFor = (entry: ContextFileEntry) =>
    prepared?.files.find((file) => file.path === normalizeContextPath(entry.path)) ?? null;

  return (
    <section className={styles.panel} aria-labelledby="context-heading">
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>Step 2 · optional</p>
          <h2 id="context-heading" className={styles.heading}>
            Related files <span className="visually-hidden">(optional)</span>
          </h2>
          <p className={styles.description}>
            Add files that call, implement, type, or test the changed code, so the AI review can
            check how the change affects them. Only files you add here are used. Nothing else is
            read from your computer unless you select a project folder, which suggests related files
            for you.
          </p>
        </div>
        <div className={styles.budget}>
          <p
            className={
              validation.tooManyFiles || validation.tooLarge ? styles.totalsError : styles.totals
            }
          >
            {entries.length} / {CONTEXT_LIMITS.maxFiles} files ·{' '}
            {formatNumber(validation.totalChars)} / {formatNumber(CONTEXT_LIMITS.maxTotalChars)}{' '}
            characters
          </p>
          <Meter value={validation.totalChars} max={CONTEXT_LIMITS.maxTotalChars} width={180} />
        </div>
      </header>

      <SegmentedControl
        label="How to add related files"
        size="sm"
        value={mode}
        onChange={(next) => {
          setMode(next);
          if (next === 'folder') setFolderOpened(true);
        }}
        options={[
          { value: 'manual', label: 'Add files manually' },
          { value: 'folder', label: 'Project folder (preview)' },
        ]}
      />

      {/* Kept mounted once opened, so switching modes keeps the scan and selection. */}
      {folderOpened && (
        <div hidden={mode !== 'folder'}>
          <Suspense
            fallback={
              <p className={styles.hint} role="status">
                Loading project folder mode…
              </p>
            }
          >
            <FolderPanel
              folder={folder}
              entries={entries}
              repositoryMap={repositoryMap}
              onAddFiles={addFromFolder}
              onLoadFromGit={onLoadFromGit}
              onLoadChangeSet={onLoadChangeSet}
            />
          </Suspense>
        </div>
      )}

      {mode === 'manual' && (
        <div
          className={styles.dropZone}
          data-dragging={isDragging}
          onDragOver={(event) => {
            event.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => {
            setIsDragging(false);
          }}
          onDrop={onDrop}
          data-testid="context-drop-zone"
        >
          <Upload size={18} aria-hidden />
          <span>Drop source files here, or</span>
          <Button
            size="sm"
            icon={<Upload size={14} aria-hidden />}
            onClick={() => fileInput.current?.click()}
            disabled={entries.length >= CONTEXT_LIMITS.maxFiles}
          >
            Add files
          </Button>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            accept={CONTEXT_FILE_ACCEPT}
            aria-label="Choose related files"
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              event.target.value = '';
              void addFiles(files);
            }}
          />
          <Button
            variant="ghost"
            size="sm"
            icon={<ClipboardPaste size={14} aria-hidden />}
            aria-expanded={isPasting}
            onClick={() => {
              setIsPasting((current) => !current);
            }}
            disabled={entries.length >= CONTEXT_LIMITS.maxFiles}
          >
            Paste a file
          </Button>
          <span className={styles.dropHint}>
            Code and text files up to {formatNumber(CONTEXT_LIMITS.maxCharsPerFile)} characters each
            · no archives or binaries
          </span>
        </div>
      )}

      {mode === 'manual' && isPasting && (
        <PasteForm
          onAdd={(path, content) => {
            onChange([...entries, createEntry(normalizeContextPath(path), content)]);
            setIsPasting(false);
          }}
          onCancel={() => {
            setIsPasting(false);
          }}
        />
      )}

      {rejected.length > 0 && (
        <div className={styles.rejected} role="alert">
          <p>
            {rejected.length === 1 ? 'This file was not added:' : 'These files were not added:'}
          </p>
          <ul>
            {rejected.map((file, index) => (
              <li key={`${file.name}-${index}`}>
                <strong>{file.name}</strong>: {file.reason}
              </li>
            ))}
          </ul>
          <button
            type="button"
            className={styles.link}
            onClick={() => {
              setRejected([]);
            }}
          >
            Dismiss
          </button>
        </div>
      )}

      {entries.length > 0 && (
        <ul className={styles.files} aria-label="Related files">
          {entries.map((entry, index) => {
            const problems = validation.problemsById.get(entry.id) ?? [];
            const language = detectLanguage(normalizeContextPath(entry.path));
            const info = preparedFor(entry);
            const RoleIcon = info ? ROLE_ICON[info.role] : FileCode;
            return (
              <li
                key={entry.id}
                className={styles.file}
                data-invalid={problems.length > 0}
                data-inclusion={info?.inclusion}
              >
                <span className={styles.fileIcon} data-role={info?.role ?? 'source'} aria-hidden>
                  <RoleIcon size={16} />
                </span>
                <div className={styles.fileMain}>
                  <div className={styles.fileRow}>
                    <input
                      className={styles.pathInput}
                      value={entry.path}
                      aria-label={`Path of related file ${index + 1}`}
                      aria-invalid={problems.length > 0}
                      maxLength={CONTEXT_LIMITS.maxPathLength}
                      onChange={(event) => {
                        onChange(
                          entries.map((other) =>
                            other.id === entry.id ? { ...other, path: event.target.value } : other,
                          ),
                        );
                      }}
                    />
                    <span className={styles.badge}>{language ?? 'unknown'}</span>
                    {entry.origin === 'folder' && (
                      <span className={styles.badge} title="Added from the project folder">
                        project folder
                      </span>
                    )}
                    {entry.origin === 'github' && (
                      <span className={styles.badge} title="Added from a GitHub pull request">
                        GitHub
                      </span>
                    )}
                    <span className={styles.size}>
                      {formatNumber(countLines(entry.content))} lines ·{' '}
                      {formatNumber(entry.content.length)} chars
                    </span>
                    <IconButton
                      aria-label={`Preview ${entry.path || `related file ${index + 1}`}`}
                      title="Preview"
                      onClick={() => {
                        onPreview(entry.id);
                      }}
                    >
                      <Eye size={15} aria-hidden />
                    </IconButton>
                    <IconButton
                      aria-label={`Remove ${entry.path || `related file ${index + 1}`}`}
                      title="Remove"
                      onClick={() => {
                        onChange(entries.filter((other) => other.id !== entry.id));
                      }}
                    >
                      <X size={15} aria-hidden />
                    </IconButton>
                  </div>
                  {problems.map((problem) => (
                    <p key={problem} className={styles.problem}>
                      {problem}
                    </p>
                  ))}
                  {entry.secrets.length > 0 && (
                    <SecretOverride
                      entry={entry}
                      onToggle={(acknowledged) => {
                        onChange(
                          entries.map((other) =>
                            other.id === entry.id
                              ? { ...other, secretsAcknowledged: acknowledged }
                              : other,
                          ),
                        );
                      }}
                    />
                  )}
                  {info && <PreparedStatus prepared={info} />}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {validation.tooManyFiles && (
        <p className={styles.problem}>
          At most {CONTEXT_LIMITS.maxFiles} related files are allowed.
        </p>
      )}
      {validation.tooLarge && (
        <p className={styles.problem}>
          Related files may total at most {formatNumber(CONTEXT_LIMITS.maxTotalChars)} characters.
          Remove some files.
        </p>
      )}

      {entries.length > 0 && (
        <div className={styles.checkArea}>
          <div className={styles.row}>
            <Button
              icon={<FileSearch size={16} aria-hidden />}
              onClick={onCheck}
              disabled={checkBlockedReason !== null || checkState.status === 'loading'}
            >
              {checkState.status === 'loading' ? 'Checking…' : 'Check context'}
            </Button>
            <span className={styles.hint}>
              {checkBlockedReason ??
                'Shows which files relate to the change and what a review would send. No AI is used.'}
            </span>
          </div>
          {checkState.status === 'error' && !isCheckStale && (
            <p className={styles.problem} role="alert">
              Context check failed: {checkState.message}
            </p>
          )}
          {prepared && (
            <div className={styles.summary} aria-label="Context check result">
              <p>
                <strong>{prepared.totals.includedFiles}</strong> of {prepared.totals.suppliedFiles}{' '}
                files would be sent
                {prepared.totals.excerptedFiles > 0 &&
                  ` (${prepared.totals.excerptedFiles} as excerpts)`}{' '}
                · {formatNumber(prepared.totals.includedChars)} characters.
              </p>
              <p>
                Changed declarations:{' '}
                {!prepared.changedFile.analyzed
                  ? `not analyzed for ${prepared.changedFile.language ?? 'this language'}`
                  : prepared.changedFile.changedSymbols.length === 0
                    ? 'none detected'
                    : prepared.changedFile.changedSymbols
                        .map((symbol) => `${symbol.name} (${symbol.change})`)
                        .join(', ')}
              </p>
              {prepared.unresolvedImports.length > 0 && (
                <p>
                  Imported by the changed file but not supplied:{' '}
                  {prepared.unresolvedImports.join(', ')}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
