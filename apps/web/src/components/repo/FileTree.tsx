import { CONTEXT_LIMITS } from '@ai-code-reviewer/shared';
import {
  EXCLUSION_LABEL,
  EXCLUSION_SHORT_LABEL,
  folderCheckState,
  lockedSelectable,
  selectedCounts,
  visibleRows,
} from '@ai-code-reviewer/repo-scan';
import type { CheckState, FileTree as Tree, TreeNode, TreeRow } from '@ai-code-reviewer/repo-scan';
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Check, ChevronRight, FileCode, Folder, FolderOpen, Minus, Search } from 'lucide-react';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { formatNumber } from '../../format';
import styles from './FileTree.module.css';

interface FileTreeProps {
  tree: Tree;
  selected: ReadonlySet<string>;
  /** Toggle one file, or every selectable file in a folder. */
  onToggle: (path: string) => void;
  /** Select every selectable file among the given paths (e.g. search results). */
  onSelectPaths: (paths: readonly string[]) => void;
  /**
   * Files that cannot be selected right now, with a short label: files already
   * in the review ("In review") and the changed file itself.
   */
  locked?: ReadonlyMap<string, string>;
}

const NO_LOCKS: ReadonlyMap<string, string> = new Map();
/** Locked files with this label are shown checked (they are already in the review). */
export const IN_REVIEW_LABEL = 'In review';

const badgeClass = styles.badge ?? '';

function StatusBadge({ node }: { node: TreeNode }) {
  if (node.kind === 'folder') {
    return node.exclusion ? (
      <Badge className={badgeClass}>
        <span title={EXCLUSION_LABEL[node.exclusion]}>{EXCLUSION_SHORT_LABEL[node.exclusion]}</span>
      </Badge>
    ) : null;
  }
  if (node.status === 'excluded' && node.exclusion) {
    return (
      <Badge className={badgeClass}>
        <span title={EXCLUSION_LABEL[node.exclusion]}>{EXCLUSION_SHORT_LABEL[node.exclusion]}</span>
      </Badge>
    );
  }
  if (node.status === 'blocked') {
    const finding = node.scanned?.secrets.find((item) => item.confidence === 'high');
    return (
      <Badge tone="danger" className={badgeClass}>
        Blocked: {finding ? `${finding.label} (line ${finding.line})` : 'credentials'}
      </Badge>
    );
  }
  if (node.status === 'too-long') {
    return (
      <Badge tone="warning" className={badgeClass}>
        Over {formatNumber(CONTEXT_LIMITS.maxCharsPerFile)} characters
      </Badge>
    );
  }
  const possible = node.scanned?.secrets ?? [];
  return possible.length > 0 ? (
    <Badge tone="warning" className={badgeClass}>
      Possible secret (line {possible.map((finding) => finding.line).join(', ')})
    </Badge>
  ) : null;
}

function CheckBox({ state, disabled }: { state: CheckState; disabled: boolean }) {
  return (
    <span className={styles.check} data-state={state} data-disabled={disabled} aria-hidden>
      {state === 'checked' && <Check size={12} strokeWidth={3} />}
      {state === 'mixed' && <Minus size={12} strokeWidth={3} />}
    </span>
  );
}

const folderMeta = (selectedCount: number, total: number) =>
  selectedCount > 0
    ? `${formatNumber(selectedCount)} of ${formatNumber(total)} selected`
    : `${formatNumber(total)} ${total === 1 ? 'file' : 'files'}`;

const canExpand = (node: TreeNode) => node.kind === 'folder' && node.exclusion === undefined;

interface RowActions {
  register: (path: string, element: HTMLDivElement | null) => void;
  focus: (path: string) => void;
  activate: (row: TreeRow) => void;
  check: (path: string, selectable: boolean) => void;
}

const checkStateOf = (
  node: TreeNode,
  selected: ReadonlySet<string>,
  counts: ReadonlyMap<string, number>,
  lockedCounts: ReadonlyMap<string, number>,
  lockedLabel: string | undefined,
): CheckState =>
  node.kind === 'folder'
    ? folderCheckState(node, counts, lockedCounts)
    : selected.has(node.path) || lockedLabel === IN_REVIEW_LABEL
      ? 'checked'
      : 'unchecked';

/**
 * One tree row. Memoized: with thousands of visible rows, a click or key press
 * re-renders only the rows whose state actually changed.
 */
const Row = memo(function Row({
  row,
  state,
  selectable,
  lockedLabel,
  selectedInFolder,
  isActive,
  searching,
  actions,
}: {
  row: TreeRow;
  state: CheckState;
  selectable: boolean;
  lockedLabel: string | undefined;
  selectedInFolder: number;
  isActive: boolean;
  searching: boolean;
  actions: RowActions;
}) {
  const { node } = row;
  const excluded =
    node.kind === 'folder' ? node.exclusion !== undefined : node.status === 'excluded';
  const FolderIcon = row.expanded ? FolderOpen : Folder;
  const register = useCallback(
    (element: HTMLDivElement | null) => {
      actions.register(node.path, element);
    },
    [actions, node.path],
  );
  return (
    <div
      ref={register}
      role="treeitem"
      aria-level={row.level}
      aria-posinset={row.posInSet}
      aria-setsize={row.setSize}
      aria-expanded={canExpand(node) ? row.expanded : undefined}
      aria-checked={
        selectable || lockedLabel === IN_REVIEW_LABEL
          ? state === 'mixed'
            ? 'mixed'
            : state === 'checked'
          : undefined
      }
      aria-disabled={selectable ? undefined : true}
      tabIndex={isActive ? 0 : -1}
      className={styles.row}
      data-excluded={excluded}
      data-status={node.kind === 'file' ? node.status : 'folder'}
      style={{ paddingInlineStart: `calc(var(--s-2) + ${row.level - 1} * 18px)` }}
      onFocus={() => {
        actions.focus(node.path);
      }}
      onClick={() => {
        actions.activate(row);
      }}
    >
      <span className={styles.chevron} data-open={row.expanded} aria-hidden>
        {canExpand(node) && !searching && <ChevronRight size={14} />}
      </span>
      <span
        className={styles.checkHit}
        onClick={(event) => {
          event.stopPropagation();
          actions.check(node.path, selectable);
        }}
      >
        <CheckBox state={state} disabled={!selectable} />
      </span>
      {node.kind === 'folder' ? (
        <FolderIcon size={15} className={styles.icon} aria-hidden />
      ) : (
        <FileCode size={15} className={styles.icon} aria-hidden />
      )}
      <span className={styles.name}>{node.name}</span>
      {lockedLabel && (
        <Badge tone="accent" className={badgeClass}>
          {lockedLabel}
        </Badge>
      )}
      <StatusBadge node={node} />
      <span className={styles.meta}>
        {node.kind === 'folder'
          ? node.exclusion
            ? 'not opened'
            : folderMeta(selectedInFolder, node.selectableCount)
          : node.scanned
            ? `${formatNumber(node.scanned.chars)} chars`
            : ''}
      </span>
    </div>
  );
});

/**
 * Accessible file tree (WAI-ARIA tree pattern, multi-select with checkboxes):
 * one tab stop; arrow keys move, Right/Left expand/collapse or go to the
 * child/parent, Home/End jump, Space toggles selection, Enter toggles a
 * folder open or a file's selection. Excluded and blocked items are shown
 * with their reason and cannot be selected.
 */
export function FileTree({
  tree,
  selected,
  onToggle,
  onSelectPaths,
  locked = NO_LOCKS,
}: FileTreeProps) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [query, setQuery] = useState('');
  const [showExcluded, setShowExcluded] = useState(true);
  const [activePath, setActivePath] = useState<string | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const focusPending = useRef(false);
  const searchId = useId();
  const hintId = useId();

  const rows = useMemo(
    () => visibleRows(tree, { expanded, query, showExcluded }),
    [tree, expanded, query, showExcluded],
  );
  const counts = useMemo(() => selectedCounts(selected), [selected]);
  const lockedCounts = useMemo(
    () => selectedCounts(lockedSelectable(tree, locked.keys())),
    [tree, locked],
  );
  const isSelectable = (node: TreeNode) =>
    node.kind === 'file'
      ? node.status === 'selectable' && !locked.has(node.path)
      : node.selectableCount - (lockedCounts.get(node.path) ?? 0) > 0;
  const indexOf = useMemo(() => new Map(rows.map((row, index) => [row.node.path, index])), [rows]);
  const activeIndex = activePath !== null ? (indexOf.get(activePath) ?? 0) : 0;
  const active: TreeRow | undefined = rows[activeIndex];

  useEffect(() => {
    if (!focusPending.current || !active) return;
    focusPending.current = false;
    rowRefs.current.get(active.node.path)?.focus();
  }, [active]);

  const moveTo = (index: number) => {
    const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
    if (!row) return;
    focusPending.current = true;
    setActivePath(row.node.path);
  };

  const setOpen = (path: string, open: boolean) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (open) next.add(path);
      else next.delete(path);
      return next;
    });
  };

  const searching = query.trim() !== '';

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!active) return;
    const { node } = active;
    let handled = true;
    switch (event.key) {
      case 'ArrowDown':
        moveTo(activeIndex + 1);
        break;
      case 'ArrowUp':
        moveTo(activeIndex - 1);
        break;
      case 'Home':
        moveTo(0);
        break;
      case 'End':
        moveTo(rows.length - 1);
        break;
      case 'ArrowRight':
        if (canExpand(node) && !active.expanded && !searching) setOpen(node.path, true);
        else if (active.expanded) moveTo(activeIndex + 1);
        break;
      case 'ArrowLeft':
        if (active.expanded && !searching) setOpen(node.path, false);
        else if (active.parentPath !== null) moveTo(indexOf.get(active.parentPath) ?? activeIndex);
        break;
      case ' ':
        if (isSelectable(node)) onToggle(node.path);
        break;
      case 'Enter':
        if (canExpand(node) && !searching) setOpen(node.path, !active.expanded);
        else if (node.kind === 'file' && isSelectable(node)) onToggle(node.path);
        break;
      default:
        handled = false;
    }
    if (handled) event.preventDefault();
  };

  // Rows are memoized, so their handlers must be stable: they read the latest
  // state through a ref instead of capturing it.
  const latest = useRef({ onToggle, searching, isSelectable });
  useEffect(() => {
    latest.current = { onToggle, searching, isSelectable };
  });
  const actions = useMemo<RowActions>(
    () => ({
      register: (path, element) => {
        if (element) rowRefs.current.set(path, element);
        else rowRefs.current.delete(path);
      },
      focus: (path) => {
        setActivePath(path);
      },
      activate: (row) => {
        setActivePath(row.node.path);
        if (canExpand(row.node) && !latest.current.searching) {
          const path = row.node.path;
          setExpanded((current) => {
            const next = new Set(current);
            if (row.expanded) next.delete(path);
            else next.add(path);
            return next;
          });
        } else if (row.node.kind === 'file' && latest.current.isSelectable(row.node)) {
          latest.current.onToggle(row.node.path);
        }
      },
      check: (path, selectable) => {
        setActivePath(path);
        if (selectable) latest.current.onToggle(path);
      },
    }),
    [],
  );

  const shownSelectable = rows.flatMap((row) =>
    row.node.kind === 'file' && isSelectable(row.node) ? [row.node.path] : [],
  );

  return (
    <div className={styles.wrapper}>
      <div className={styles.toolbar}>
        <label htmlFor={searchId} className="visually-hidden">
          Search files
        </label>
        <div className={styles.search}>
          <Search size={14} aria-hidden />
          <input
            id={searchId}
            type="search"
            placeholder="Search files"
            value={query}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
        </div>
        <label className={styles.toggle}>
          <input
            type="checkbox"
            checked={showExcluded}
            onChange={(event) => {
              setShowExcluded(event.target.checked);
            }}
          />
          Show excluded items
        </label>
        {searching && shownSelectable.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              onSelectPaths(shownSelectable);
            }}
          >
            Select {formatNumber(shownSelectable.length)} shown
          </Button>
        )}
        {!searching && expanded.size > 0 && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setExpanded(new Set());
            }}
          >
            Collapse all
          </Button>
        )}
      </div>

      <p id={hintId} className="visually-hidden">
        Use the arrow keys to move, Space to select, Enter to open a folder.
      </p>
      {rows.length === 0 ? (
        <p className={styles.empty} role="status">
          {searching ? `No files match “${query.trim()}”.` : 'No files to show.'}
        </p>
      ) : (
        <div
          role="tree"
          aria-label={`Files in ${tree.root.name}`}
          aria-describedby={hintId}
          className={styles.tree}
          onKeyDown={onKeyDown}
          data-testid="file-tree"
        >
          {rows.map((row, index) => (
            <Row
              key={row.node.path}
              row={row}
              state={checkStateOf(
                row.node,
                selected,
                counts,
                lockedCounts,
                locked.get(row.node.path),
              )}
              selectable={isSelectable(row.node)}
              lockedLabel={locked.get(row.node.path)}
              selectedInFolder={row.node.kind === 'folder' ? (counts.get(row.node.path) ?? 0) : 0}
              isActive={index === activeIndex}
              searching={searching}
              actions={actions}
            />
          ))}
        </div>
      )}
    </div>
  );
}
