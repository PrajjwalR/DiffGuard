import { CONTEXT_LIMITS } from '@ai-code-reviewer/shared';
import { EXCLUSION_LABEL } from '@ai-code-reviewer/repo-scan';
import type {
  ChangedFileMatch,
  DependencyGraph,
  Suggestion,
  SuggestionResult,
} from '@ai-code-reviewer/repo-scan';
import { useId, useState } from 'react';
import { GitBranch, Search } from 'lucide-react';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Callout } from '../../ui/Callout';
import { formatNumber } from '../../format';
import styles from './SuggestedFiles.module.css';

/** Shown first; the rest behind "Show all". */
const INITIAL_SHOWN = 12;
const MAX_CHOOSER_RESULTS = 8;

const ROLE_LABEL: Readonly<Record<Suggestion['role'], string | null>> = {
  test: 'Test',
  types: 'Types',
  source: null,
  other: null,
};

/** Lets the user say which folder file is the changed file (search by path). */
function ChangedFileChooser({
  graph,
  candidates,
  onChoose,
  onCancel,
}: {
  graph: DependencyGraph;
  candidates: readonly string[];
  onChoose: (path: string) => void;
  onCancel?: () => void;
}) {
  const [query, setQuery] = useState('');
  const inputId = useId();
  const needle = query.trim().toLowerCase();
  const results =
    needle === ''
      ? candidates.slice(0, MAX_CHOOSER_RESULTS)
      : [...graph.files.keys()]
          .filter((path) => path.toLowerCase().includes(needle))
          .slice(0, MAX_CHOOSER_RESULTS);
  return (
    <div className={styles.chooser} role="group" aria-label="Choose the changed file">
      <label htmlFor={inputId} className={styles.chooserLabel}>
        Find the changed file in this folder
      </label>
      <div className={styles.chooserRow}>
        <div className={styles.search}>
          <Search size={14} aria-hidden />
          <input
            id={inputId}
            type="search"
            placeholder="e.g. cart.ts"
            value={query}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
        </div>
        {onCancel && (
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
      {results.length > 0 ? (
        <ul className={styles.chooserList} aria-label="Matching files">
          {results.map((path) => (
            <li key={path}>
              <button
                type="button"
                className={styles.chooserItem}
                onClick={() => {
                  onChoose(path);
                }}
              >
                {path}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        needle !== '' && (
          <p className={styles.muted}>No analyzable file matches “{query.trim()}”.</p>
        )
      )}
    </div>
  );
}

function StatusBadges({ suggestion, locked }: { suggestion: Suggestion; locked?: string }) {
  const role = ROLE_LABEL[suggestion.role];
  return (
    <>
      <Badge tone={suggestion.step === 1 ? 'accent' : 'neutral'}>
        {suggestion.step === 1 ? 'Direct' : '2 steps'}
      </Badge>
      {role && <Badge>{role}</Badge>}
      {suggestion.uncertain && <Badge tone="warning">Uncertain</Badge>}
      {locked && <Badge tone="success">{locked}</Badge>}
      {suggestion.status === 'blocked' && <Badge tone="danger">Blocked: credentials</Badge>}
      {suggestion.status === 'too-long' && (
        <Badge tone="warning">Over {formatNumber(CONTEXT_LIMITS.maxCharsPerFile)} characters</Badge>
      )}
      {suggestion.possibleSecrets > 0 && <Badge tone="warning">Possible secret</Badge>}
    </>
  );
}

function SuggestionItem({
  suggestion,
  checked,
  locked,
  onToggle,
}: {
  suggestion: Suggestion;
  checked: boolean;
  locked: string | undefined;
  onToggle: (path: string) => void;
}) {
  const reasonsId = useId();
  const selectable = suggestion.status === 'selectable' && !locked;
  return (
    <li
      className={styles.item}
      data-uncertain={suggestion.uncertain}
      data-disabled={!selectable}
      data-testid="suggestion"
    >
      <input
        type="checkbox"
        className={styles.checkbox}
        checked={checked || locked !== undefined}
        disabled={!selectable}
        aria-describedby={reasonsId}
        aria-label={suggestion.path}
        onChange={() => {
          onToggle(suggestion.path);
        }}
      />
      <div className={styles.itemMain}>
        <div className={styles.itemHead}>
          <span className={styles.path}>{suggestion.path}</span>
          <StatusBadges suggestion={suggestion} {...(locked ? { locked } : {})} />
          <span className={styles.size}>{formatNumber(suggestion.chars)} chars</span>
        </div>
        <ul id={reasonsId} className={styles.reasons}>
          {suggestion.reasons.map((reason) => (
            <li key={`${reason.kind}-${reason.via ?? ''}-${reason.text}`}>
              {reason.text}
              {reason.uncertain && reason.note && (
                <span className={styles.note}> · Uncertain: {reason.note}</span>
              )}
            </li>
          ))}
          {suggestion.status === 'blocked' && (
            <li className={styles.blocked}>Credentials found: it can never be sent.</li>
          )}
          {suggestion.status === 'too-long' && (
            <li className={styles.note}>
              Too long to send whole; add an excerpt manually instead.
            </li>
          )}
        </ul>
      </div>
    </li>
  );
}

function ChangedImportsNotes({ result }: { result: SuggestionResult }) {
  const { missing, excluded, packages, computed } = result.changedImports;
  if (missing.length + excluded.length + packages.length + computed.length === 0) return null;
  return (
    <div className={styles.notes} aria-label="Imports of the changed file that cannot be suggested">
      {missing.length > 0 && (
        <p>
          <strong>Not found in the folder:</strong>{' '}
          {missing.map((ref) => `${ref.specifier} (line ${ref.line})`).join(', ')}
        </p>
      )}
      {excluded.length > 0 && (
        <p>
          <strong>Excluded, never read:</strong>{' '}
          {excluded
            .map(
              (ref) =>
                `${ref.specifier} → ${ref.target ?? ''}${ref.exclusion ? ` (${EXCLUSION_LABEL[ref.exclusion]})` : ''}`,
            )
            .join(', ')}
        </p>
      )}
      {packages.length > 0 && (
        <p>
          <strong>Packages, outside the folder:</strong> {packages.join(', ')}
        </p>
      )}
      {computed.length > 0 && (
        <p>
          <strong>Computed imports, cannot be followed:</strong>{' '}
          {computed.map((item) => `${item.form} (line ${item.line})`).join(', ')}
        </p>
      )}
    </div>
  );
}

const MATCH_TEXT: Readonly<Record<'exact' | 'suffix' | 'chosen', string>> = {
  exact: 'matches the file name in Step 1',
  suffix: 'matched by the end of its path to the file name in Step 1',
  chosen: 'chosen by you',
};

interface SuggestedFilesProps {
  graph: DependencyGraph;
  match: ChangedFileMatch;
  /** The changed file in the folder, or null when it is not known yet. */
  changedPath: string | null;
  chosen: boolean;
  result: SuggestionResult | null;
  selected: ReadonlySet<string>;
  locked: ReadonlyMap<string, string>;
  onToggle: (path: string) => void;
  onChooseChanged: (path: string | null) => void;
  /** Re-applies the automatic selection. */
  onUseSuggestions: () => void;
}

/**
 * Files related to the changed file, from the folder's import graph, with the
 * reasons each one was suggested. Everything is computed in the browser from
 * scan metadata and the Step 1 code; nothing is read or sent.
 */
export function SuggestedFiles({
  graph,
  match,
  changedPath,
  chosen,
  result,
  selected,
  locked,
  onToggle,
  onChooseChanged,
  onUseSuggestions,
}: SuggestedFilesProps) {
  const [choosing, setChoosing] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const headingId = useId();
  const candidates = match.kind === 'ambiguous' ? match.candidates : [];

  if (!changedPath || choosing) {
    return (
      <section className={styles.panel} aria-labelledby={headingId}>
        <h3 id={headingId} className={styles.heading}>
          <GitBranch size={15} aria-hidden /> Suggested related files
        </h3>
        {!changedPath && (
          <p className={styles.lead}>
            {match.kind === 'ambiguous'
              ? 'Several files in this folder match the file name in Step 1. Which one is the changed file?'
              : 'To suggest related files, the reviewer needs to know which file in this folder is the changed file. Enter its path as the file name in Step 1, or choose it here.'}
          </p>
        )}
        <ChangedFileChooser
          graph={graph}
          candidates={candidates}
          onChoose={(path) => {
            setChoosing(false);
            onChooseChanged(path);
          }}
          {...(choosing
            ? {
                onCancel: () => {
                  setChoosing(false);
                },
              }
            : {})}
        />
      </section>
    );
  }

  const suggestions = result?.suggestions ?? [];
  const shown = showAll ? suggestions : suggestions.slice(0, INITIAL_SHOWN);
  const selectedCount = suggestions.filter((s) => selected.has(s.path)).length;

  return (
    <section className={styles.panel} aria-labelledby={headingId}>
      <div className={styles.head}>
        <h3 id={headingId} className={styles.heading}>
          <GitBranch size={15} aria-hidden /> Suggested related files
        </h3>
        <div className={styles.headActions}>
          <Button size="sm" variant="ghost" onClick={onUseSuggestions}>
            Use suggested selection
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setChoosing(true);
            }}
          >
            Change file
          </Button>
        </div>
      </div>
      <p className={styles.lead}>
        For the changed file <strong className={styles.path}>{changedPath}</strong> (
        {MATCH_TEXT[chosen ? 'chosen' : match.kind === 'exact' ? 'exact' : 'suffix']}).
        {chosen && (
          <>
            {' '}
            <button
              type="button"
              className={styles.link}
              onClick={() => {
                onChooseChanged(null);
              }}
            >
              Use the Step 1 file name
            </button>
          </>
        )}
      </p>

      {result?.language === null && (
        <Callout tone="info">
          Imports are detected only in JavaScript, TypeScript, and Python files. For this file, only
          tests with a matching name are suggested; choose other related files in the tree below.
        </Callout>
      )}

      {suggestions.length === 0 ? (
        <p className={styles.muted} role="status">
          No related files were found in this folder. You can still choose files in the tree below.
        </p>
      ) : (
        <>
          <p className={styles.muted}>
            {formatNumber(suggestions.length)} found, ranked by how closely they relate (up to two
            import steps away) · {formatNumber(selectedCount)} selected. Certain matches that fit
            the review limits are selected for you; change the selection as you like. “Uncertain”
            means the relationship is a guess and is never selected automatically.
          </p>
          <ul className={styles.list} aria-label="Suggested related files">
            {shown.map((suggestion) => (
              <SuggestionItem
                key={suggestion.path}
                suggestion={suggestion}
                checked={selected.has(suggestion.path)}
                locked={locked.get(suggestion.path)}
                onToggle={onToggle}
              />
            ))}
          </ul>
          {suggestions.length > INITIAL_SHOWN && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setShowAll((current) => !current);
              }}
            >
              {showAll ? 'Show fewer' : `Show all ${formatNumber(suggestions.length)}`}
            </Button>
          )}
        </>
      )}
      {result?.limited && (
        <p className={styles.muted}>
          The changed file is connected to many files: the second step was explored only from the 50
          closest ones.
        </p>
      )}
      {result && <ChangedImportsNotes result={result} />}
    </section>
  );
}
