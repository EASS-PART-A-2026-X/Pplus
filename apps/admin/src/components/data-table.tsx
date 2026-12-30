import * as P from '@radix-ui/react-popover';
import { ArrowDown, ArrowUp, Search, SlidersHorizontal, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useSearchParams } from 'react-router';
import { Button, EmptyState, ErrorState, FilterChip, IconButton, Input, Skeleton } from '@/components/ui';
import { cx } from '@/lib/cx';
import {
  ariaSort,
  nextSort,
  parseSort,
  sameSort,
  searchRows,
  selectedText,
  serializeSort,
  shownText,
  sortRows,
  stepIndex,
  withParams,
  type Sort,
  type SortDir,
  type SortValue,
} from '@/lib/table';

export type { Sort, SortDir, SortValue } from '@/lib/table';

/* ── URL-synced list state (G-1) ──────────────────────────────────────── */

export type TableState = {
  /** What the search box shows right now (updates on every keystroke). */
  q: string;
  setQ: (v: string) => void;
  /** The search as it stands in the URL: debounced and trimmed. Fetch and filter with this one. */
  query: string;
  sort: Sort | null;
  setSort: (s: Sort | null) => void;
  /** A header click: same column flips, a new column starts at `firstDir`. */
  toggleSort: (key: string, firstDir?: SortDir) => void;
  /** The filter params named in `useTableState({ filters })`; absent ones are `undefined`. */
  filters: Record<string, string | undefined>;
  setFilter: (key: string, value: string | null | undefined) => void;
  setFilters: (changes: Record<string, string | null | undefined>) => void;
  /** Number of active filters, counting the search as one. */
  activeCount: number;
  isFiltered: boolean;
  /** Clears the search and every named filter; keeps the sort and any other params. */
  clearAll: () => void;
};

export type TableStateOptions = {
  /** URL params this list owns as filters (e.g. `['status', 'supplier']`). */
  filters?: readonly string[];
  /** Sort when the URL has none; never written to the URL. */
  defaultSort?: Sort | null;
  /** Search debounce before it reaches the URL. Default 150 ms. */
  debounceMs?: number;
  /** Prefix for every param, for two lists on one page (`prefix: 'm_'` → `m_q`, `m_sort`). */
  prefix?: string;
};

/**
 * Search, sort and filters of a list, kept in the URL (`?q=&sort=-date&status=draft`), so Back,
 * reload and a shared link all restore the same view. Changes replace the history entry.
 *
 *   const t = useTableState({ filters: ['status'], defaultSort: { key: 'date', dir: 'desc' } });
 */
export function useTableState(opts: TableStateOptions = {}): TableState {
  const { filters: keys = [], defaultSort = null, debounceMs = 150, prefix = '' } = opts;
  const [params, setParams] = useSearchParams();
  const qKey = `${prefix}q`;
  const sortKey = `${prefix}sort`;
  const urlQ = params.get(qKey) ?? '';
  const [q, setQLocal] = useState(urlQ);
  const written = useRef(urlQ);
  const keysSig = keys.join('|');
  const defaultSig = serializeSort(defaultSort);

  // React Router's functional setSearchParams starts from the params of the last render, and the
  // data router commits a navigation asynchronously: two updates before the next render (debounced
  // search + header click, chip + sort) would each start from the same stale URL and the second
  // would drop the first. So every update starts from the last params *written*, until the URL
  // itself changes (then the URL is the truth again: back/forward, links).
  // Only a committed URL that we did not write resets it. The router navigates in a transition and
  // commits behind the address bar, so an older write of ours can land after a newer one was made,
  // and a render it interrupts can show the URL from before: neither may reset to it, or the next
  // write would drop a filter (tests: items list "survive a reload", "two URL updates").
  const latest = useRef(params);
  const pending = useRef<string[]>([]);
  useLayoutEffect(() => {
    const i = pending.current.indexOf(params.toString());
    if (i >= 0) {
      pending.current.splice(0, i + 1);
      return;
    }
    latest.current = params;
    pending.current = [];
  }, [params]);
  const update = useCallback(
    (changes: Record<string, string | null | undefined>) => {
      const next = withParams(latest.current, changes);
      latest.current = next;
      pending.current.push(next.toString());
      setParams(next, { replace: true });
    },
    [setParams],
  );

  // Back/forward or a link changed the URL: the box follows.
  useEffect(() => {
    if (urlQ !== written.current) {
      written.current = urlQ;
      setQLocal(urlQ);
    }
  }, [urlQ]);

  // Typing reaches the URL after a pause.
  useEffect(() => {
    const v = q.trim();
    if (v === written.current) return;
    const t = setTimeout(() => {
      written.current = v;
      update({ [qKey]: v });
    }, debounceMs);
    return () => clearTimeout(t);
  }, [q, qKey, debounceMs, update]);

  const sort = parseSort(params.get(sortKey), defaultSort);
  const filters = useMemo(() => {
    const out: Record<string, string | undefined> = {};
    for (const k of keysSig ? keysSig.split('|') : []) out[k] = params.get(prefix + k) ?? undefined;
    return out;
  }, [params, keysSig, prefix]);
  const query = urlQ.trim();
  const activeCount = Object.values(filters).filter(Boolean).length + (query ? 1 : 0);

  return {
    q,
    setQ: setQLocal,
    query,
    sort,
    setSort: (s) => update({ [sortKey]: sameSort(s, parseSort(defaultSig)) ? null : serializeSort(s) }),
    toggleSort: (key, firstDir) => {
      const s = nextSort(sort, key, firstDir);
      update({ [sortKey]: sameSort(s, parseSort(defaultSig)) ? null : serializeSort(s) });
    },
    filters,
    setFilter: (key, value) => update({ [prefix + key]: value }),
    setFilters: (changes) =>
      update(Object.fromEntries(Object.entries(changes).map(([k, v]) => [prefix + k, v]))),
    activeCount,
    isFiltered: activeCount > 0,
    clearAll: () => {
      written.current = '';
      setQLocal('');
      update({ [qKey]: null, ...Object.fromEntries(Object.keys(filters).map((k) => [prefix + k, null])) });
    },
  };
}

/* ── Columns ──────────────────────────────────────────────────────────── */

export type Column<T> = {
  /** Stable id; also the sort key in the URL. */
  id: string;
  header: ReactNode;
  cell: (row: T, index: number) => ReactNode;
  /** Client-side sort value. Giving one makes the header sortable. */
  sortValue?: (row: T) => SortValue;
  /** Sortable without a client value (the server sorts by `state.sort`). */
  sortable?: boolean;
  /** Direction of the first click. Numbers and dates usually want `'desc'`. Default `'asc'`. */
  firstDir?: SortDir;
  /** Number column: end-aligned, tabular figures. */
  num?: boolean;
  /** On both th and td, e.g. responsive visibility: `'hidden @min-[760px]:table-cell'`. */
  className?: string;
  headClassName?: string;
  cellClassName?: string | ((row: T) => string | undefined);
  /** Header tooltip. */
  title?: string;
  /** Width of the placeholder bar while loading (Tailwind class). Default `w-3/4`. */
  skeleton?: string;
};

/**
 * Client-side search and sort for a list that arrives whole. Server-side lists skip this and send
 * `state.query` / `state.sort` to the API instead.
 *
 *   const view = useTableRows(items, { state: t, columns, searchText: (it) => `${it.name_he} ${it.sku}` });
 */
export function useTableRows<T>(
  rows: readonly T[] | undefined,
  opts: { state: Pick<TableState, 'query' | 'sort'>; columns: Column<T>[]; searchText?: (row: T) => string },
): T[] | undefined {
  const { state, columns, searchText } = opts;
  const { query, sort } = state;
  return useMemo(() => {
    if (!rows) return undefined;
    const found = searchText ? searchRows(rows, query, searchText) : [...rows];
    const byId = new Map(columns.map((c) => [c.id, c.sortValue]));
    return sortRows(found, sort, (row, key) => byId.get(key)?.(row));
    // columns/searchText are usually inline: re-run on data, query and sort only.
  }, [rows, query, sort?.key, sort?.dir]);
}

/* ── Filter bar parts ─────────────────────────────────────────────────── */

/** A quick chip bound to one URL filter: active when `filters[param] === value` (`null` = absent). */
export type QuickFilter = { param: string; value: string | null; label: ReactNode; count?: number };
/** A chip under the bar naming an active filter ("ספק: פלסטופק ✕"). Default ✕ clears `param`. */
export type ActiveFilter = { param?: string; label: string; onRemove?: () => void };

export type DataTableProps<T> = {
  rows: readonly T[] | undefined;
  columns: Column<T>[];
  rowKey: (row: T) => string;
  /** Accessible name of the table ("מוצרים"). */
  label: string;
  state?: TableState;

  /* filter bar */
  search?: { placeholder: string; label?: string; /** `/` focuses it (default true; one per page). */ pageFilter?: boolean };
  quickFilters?: QuickFilter[];
  quickLabel?: string;
  /** Body of the "סינון" popover for the less-used fields. */
  moreFilters?: ReactNode;
  /** Badge on the "סינון" button: how many popover fields are set. */
  moreFiltersCount?: number;
  activeFilters?: ActiveFilter[];
  /** At the end of the filter bar (segmented control, column picker…). */
  toolbar?: ReactNode;
  /** Keep the toolbar right after the quick chips instead of pushing it to the far end (a related filter chip). */
  toolbarInline?: boolean;

  /* states */
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  /** Placeholder data while a new query loads: rows dim. */
  stale?: boolean;
  /** Text when there is nothing at all (no filters). */
  empty?: ReactNode;
  emptyAction?: ReactNode;
  /** Text when filters hide everything. Default: "אין שורות שמתאימות לסינון." */
  noResults?: ReactNode;
  /** Extra suggestion next to "נקה סינון" ("צור מוצר בשם '…'"). */
  noResultsAction?: ReactNode;
  skeletonRows?: number;

  /* rows */
  onRowClick?: (row: T) => void;
  /** Enter and double-click. Defaults to `onRowClick`. */
  onRowOpen?: (row: T) => void;
  /** J/K or the arrows moved focus onto a row (a preview pane follows). */
  onRowFocus?: (row: T) => void;
  /** The row a side pane shows: highlighted with the bag bar. */
  activeKey?: string | null;
  rowClassName?: (row: T) => string | undefined;
  /** Name of a row for its checkbox ("בחר שקית 50×60"). */
  rowLabel?: (row: T) => string;
  /** Actions at the row's end, shown on hover / focus (always on touch screens). */
  rowActions?: (row: T) => ReactNode;

  /* selection */
  /** Turns on checkboxes and the floating bar; renders the bar's actions. */
  bulkActions?: (selected: T[], clear: () => void) => ReactNode;
  /** Controlled selection (row keys), for pages that select rows from outside the table too. */
  selected?: ReadonlySet<string>;
  onSelectedChange?: (next: ReadonlySet<string>) => void;
  /** The selected rows, for a list that loads in pages and can select rows not loaded yet. Default: the loaded rows whose key is selected. */
  selectedRowsOf?: (keys: ReadonlySet<string>) => T[];
  /**
   * Replaces a row's checkbox with another control (the items list selects by its product icon).
   * `toggle(true)` selects the range from the last toggled row (Shift-click).
   */
  selectCell?: (row: T, ctx: { checked: boolean; label: string; toggle: (range: boolean) => void }) => ReactNode;
  /** Between the filter bar and the table (a facet panel). */
  beforeTable?: ReactNode;

  /* long lists */
  /** Rows rendered before "הצג עוד". Default 50; 0 renders all. */
  pageSize?: number;
  /** Server pagination after the loaded rows ("טען עוד 100"). */
  loadMore?: { hasMore: boolean; loading?: boolean; onLoadMore: () => void; label?: string };
  /** Known total (server lists) for the footer count. */
  total?: number;
  /** The footer count in the list's own words ("4 קבלות"); default "4 שורות" / "מוצגות 50 מתוך 230". */
  countText?: (shown: number, total: number) => string;
  footer?: ReactNode;

  /* layout */
  dense?: boolean;
  /** Table min-width (px) for lists that scroll sideways on a phone. */
  minWidth?: number;
  /** Header sticks under the top bar while the page scrolls. Default true. */
  stickyHeader?: boolean;
  className?: string;
  /** Hint under the table ("J/K לדפדוף"). */
  hint?: ReactNode;
};

const TYPING = 'input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable=""], [contenteditable="true"]';

/**
 * The one list (G-1): filter bar, sortable sticky header, selection with a floating bar, hover
 * actions, skeleton / empty / no-results / error states, J/K + Enter, and "show more".
 * It renders `rows` in the order given; use `useTableRows` for client-side search and sort.
 *
 *   <DataTable label="קבלות" rows={view} columns={cols} rowKey={(d) => d.id} state={t}
 *     search={{ placeholder: 'מספר, ספק או תעודה' }} onRowClick={(d) => navigate(`/documents/${d.id}`)} />
 */
/** Publishes the selection bar's height as --bulk-bar-h (the assistant's phone launcher stacks above it). */
function trackBarHeight(el: HTMLElement | null) {
  if (!el) return;
  const root = document.documentElement;
  const set = () => root.style.setProperty('--bulk-bar-h', `${el.offsetHeight}px`);
  set();
  const ro = new ResizeObserver(set);
  ro.observe(el);
  return () => {
    ro.disconnect();
    root.style.removeProperty('--bulk-bar-h');
  };
}

export function DataTable<T>(props: DataTableProps<T>) {
  const {
    rows,
    columns,
    rowKey,
    label,
    state,
    loading,
    error,
    onRetry,
    stale,
    onRowClick,
    onRowFocus,
    activeKey,
    rowClassName,
    rowLabel,
    rowActions,
    bulkActions,
    pageSize = 50,
    loadMore,
    total,
    dense,
    minWidth,
    stickyHeader = true,
    className,
    hint,
  } = props;
  const onRowOpen = props.onRowOpen ?? onRowClick;
  const interactive = Boolean(onRowClick || onRowOpen);
  const tbodyRef = useRef<HTMLTableSectionElement>(null);
  const [ownSelected, setOwnSelected] = useState<ReadonlySet<string>>(() => new Set());
  const selected = props.selected ?? ownSelected;
  const onSelectedChange = props.onSelectedChange;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const setSelected = useCallback(
    (next: ReadonlySet<string> | ((s: ReadonlySet<string>) => ReadonlySet<string>)) => {
      const value = typeof next === 'function' ? next(selectedRef.current) : next;
      selectedRef.current = value;
      if (onSelectedChange) onSelectedChange(value);
      else setOwnSelected(value);
    },
    [onSelectedChange],
  );
  const lastToggled = useRef<string | null>(null);

  // "Show more" window: back to the first page whenever the view changes.
  const viewSig = state ? `${state.query}|${serializeSort(state.sort)}|${JSON.stringify(state.filters)}` : '';
  const [limit, setLimit] = useState(pageSize);
  useEffect(() => setLimit(pageSize), [viewSig, pageSize]);

  const all = rows ?? [];
  const shown = pageSize > 0 ? all.slice(0, limit) : all;
  const { selectedRowsOf } = props;
  const selectedRows = useMemo(
    () => (selectedRowsOf ? selectedRowsOf(selected) : all.filter((r) => selected.has(rowKey(r)))),
    [all, selected, rowKey, selectedRowsOf],
  );
  const clearSelection = useCallback(() => setSelected(new Set()), [setSelected]);
  const toggle = (key: string, range = false) => {
    const keys = shown.map(rowKey);
    const from = lastToggled.current ? keys.indexOf(lastToggled.current) : -1;
    const to = keys.indexOf(key);
    lastToggled.current = key;
    setSelected((s) => {
      const n = new Set(s);
      if (range && from >= 0 && to >= 0) {
        for (const k of keys.slice(Math.min(from, to), Math.max(from, to) + 1)) n.add(k);
      } else if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  };
  const allShownSelected = shown.length > 0 && shown.every((r) => selected.has(rowKey(r)));
  const someSelected = selectedRows.length > 0;
  const headBox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (headBox.current) headBox.current.indeterminate = someSelected && !allShownSelected;
  }, [someSelected, allShownSelected]);

  const onKeyDown = (e: KeyboardEvent<HTMLTableSectionElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return;
    const target = e.target as HTMLElement;
    if (target.closest(TYPING)) return;
    const trs = [...(tbodyRef.current?.querySelectorAll<HTMLTableRowElement>('tr[data-row]') ?? [])];
    const tr = target.closest<HTMLTableRowElement>('tr[data-row]');
    const i = tr ? trs.indexOf(tr) : -1;
    const down = e.code === 'KeyJ' || e.key === 'ArrowDown';
    const up = e.code === 'KeyK' || e.key === 'ArrowUp';
    if (down || up) {
      e.preventDefault();
      const next = trs[stepIndex(i, trs.length, down ? 1 : -1)];
      next?.focus();
      const row = next ? shown[Number(next.dataset.index)] : undefined;
      if (row !== undefined) onRowFocus?.(row);
      return;
    }
    const row = tr ? shown[Number(tr.dataset.index)] : undefined;
    if (row === undefined || target !== tr) return;
    if (e.key === 'Enter' && onRowOpen) {
      e.preventDefault();
      onRowOpen(row);
    } else if (e.code === 'KeyX' && bulkActions) {
      e.preventDefault();
      toggle(rowKey(row));
    }
  };

  const isFiltered = state?.isFiltered ?? false;
  const sticky = stickyHeader
    ? minWidth
      ? 'overflow-x-auto xl:overflow-x-clip xl:[&_thead_th]:top-16'
      : 'overflow-x-auto md:overflow-x-clip md:[&_thead_th]:top-16'
    : 'overflow-x-auto';

  const head = (
    <thead>
      <tr>
        {bulkActions && (
          <th scope="col" className={cx('!pe-0', props.selectCell ? 'w-px' : 'w-10')}>
            <input
              ref={headBox}
              type="checkbox"
              className="size-4 cursor-pointer accent-bag align-middle"
              aria-label={allShownSelected ? 'בטל בחירת הכול' : 'בחר הכול'}
              checked={allShownSelected}
              disabled={!shown.length}
              onChange={() =>
                setSelected(allShownSelected ? new Set() : new Set([...selected, ...shown.map(rowKey)]))
              }
            />
          </th>
        )}
        {columns.map((c) => {
          const sortable = Boolean(state && (c.sortValue || c.sortable));
          const th = cx(c.num && 'num', c.className, c.headClassName);
          if (!sortable || !state)
            return (
              <th key={c.id} scope="col" className={th} title={c.title}>
                {c.header}
              </th>
            );
          const active = state.sort?.key === c.id;
          return (
            <th key={c.id} scope="col" className={th} title={c.title} aria-sort={ariaSort(state.sort, c.id)}>
              <button
                type="button"
                className={cx('inline-flex items-center gap-1 hover:text-ink', active && 'text-ink')}
                onClick={() => state.toggleSort(c.id, c.firstDir)}
              >
                {c.header}
                {active ? (
                  state.sort?.dir === 'asc' ? (
                    <ArrowDown className="size-3.5" aria-hidden />
                  ) : (
                    <ArrowUp className="size-3.5" aria-hidden />
                  )
                ) : (
                  <ArrowDown className="size-3.5 opacity-0" aria-hidden />
                )}
              </button>
            </th>
          );
        })}
        {rowActions && (
          <th scope="col" className="w-px">
            <span className="sr-only">פעולות</span>
          </th>
        )}
      </tr>
    </thead>
  );

  const table = (body: ReactNode, busy = false) => (
    <div
      className={cx('@container transition-opacity', sticky, stale && 'opacity-60')}
      aria-busy={busy || stale || undefined}
    >
      <table
        className={cx('dt', dense && 'dense')}
        style={minWidth ? { minWidth } : undefined}
        aria-label={label}
      >
        {head}
        {body}
      </table>
    </div>
  );

  let content: ReactNode;
  if (error) {
    content = <ErrorState error={error} onRetry={onRetry} />;
  } else if (loading || !rows) {
    content = table(
      <tbody>
        {Array.from({ length: props.skeletonRows ?? 6 }, (_, i) => (
          <tr key={i}>
            {bulkActions && <td />}
            {columns.map((c) => (
              <td key={c.id} className={cx(c.num && 'num', c.className)}>
                <Skeleton className={cx('h-4', c.num && 'ms-auto', c.skeleton ?? (c.num ? 'w-12' : 'w-3/4'))} />
              </td>
            ))}
            {rowActions && <td />}
          </tr>
        ))}
      </tbody>,
      true,
    );
  } else if (!rows.length) {
    content = isFiltered ? (
      <EmptyState
        text={props.noResults ?? 'אין שורות שמתאימות לסינון.'}
        action={
          <div className="flex flex-wrap gap-2">
            {state && <Button onClick={state.clearAll}>נקה סינון</Button>}
            {props.noResultsAction}
          </div>
        }
      />
    ) : (
      <EmptyState text={props.empty ?? 'עוד אין כאן שורות.'} action={props.emptyAction} />
    );
  } else {
    content = table(
      <tbody ref={tbodyRef} onKeyDown={onKeyDown}>
        {shown.map((row, i) => {
          const key = rowKey(row);
          const isActive = activeKey === key;
          const isSel = selected.has(key);
          return (
            <tr
              key={key}
              data-row
              data-index={i}
              data-id={key}
              data-href={interactive || undefined}
              data-active={isActive || isSel || undefined}
              aria-selected={bulkActions ? isSel : activeKey !== undefined ? isActive : undefined}
              tabIndex={interactive ? 0 : undefined}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              onDoubleClick={props.onRowOpen ? () => props.onRowOpen?.(row) : undefined}
              className={cx('group outline-offset-[-2px]', rowClassName?.(row))}
            >
              {bulkActions && (
                <td
                  className={cx('relative !pe-0', props.selectCell ? 'w-px py-1.5' : 'w-10')}
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {isActive && <ActiveBar />}
                  {props.selectCell ? (
                    props.selectCell(row, {
                      checked: isSel,
                      label: rowLabel ? `בחר ${rowLabel(row)}` : `בחר שורה ${i + 1}`,
                      toggle: (range) => toggle(key, range),
                    })
                  ) : (
                    <input
                      type="checkbox"
                      className="size-4 cursor-pointer accent-bag align-middle"
                      checked={isSel}
                      onChange={() => toggle(key)}
                      aria-label={rowLabel ? `בחר ${rowLabel(row)}` : `בחר שורה ${i + 1}`}
                    />
                  )}
                </td>
              )}
              {columns.map((c, ci) => {
                const extra = typeof c.cellClassName === 'function' ? c.cellClassName(row) : c.cellClassName;
                return (
                  <td key={c.id} className={cx(c.num && 'num', c.className, extra, ci === 0 && !bulkActions && 'relative')}>
                    {ci === 0 && !bulkActions && isActive && <ActiveBar />}
                    {c.cell(row, i)}
                  </td>
                );
              })}
              {rowActions && (
                <td className="w-px whitespace-nowrap" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
                  <div className="flex items-center justify-end gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 group-data-[active=true]:opacity-100 [@media(hover:none)]:opacity-100">
                    {rowActions(row)}
                  </div>
                </td>
              )}
            </tr>
          );
        })}
      </tbody>,
    );
  }

  const hasMoreLocal = pageSize > 0 && all.length > limit;
  const showFooter = Boolean(rows?.length) && !error && !loading;

  return (
    <div className={cx('min-w-0', className)}>
      <FilterBar {...props} />
      {props.beforeTable}
      {content}
      {showFooter && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-[13px] text-ink-2">
          <span className="tnum" aria-live="polite">
            {(props.countText ?? shownText)(shown.length, Math.max(total ?? 0, all.length))}
          </span>
          {hasMoreLocal && (
            <Button variant="quiet" size="s" onClick={() => setLimit((l) => l + pageSize)}>
              הצג עוד {Math.min(pageSize, all.length - limit)}
            </Button>
          )}
          {!hasMoreLocal && loadMore?.hasMore && (
            <Button variant="quiet" size="s" loading={loadMore.loading} onClick={loadMore.onLoadMore}>
              {loadMore.label ?? 'טען עוד'}
            </Button>
          )}
          {props.footer}
          {hint && <span className="text-[12.5px] text-ink-3">{hint}</span>}
        </div>
      )}
      {bulkActions && someSelected && (
        <div
          role="toolbar"
          data-bulk-bar
          ref={trackBarHeight}
          aria-label="פעולות על הבחירה"
          className="no-print anim-pop fixed inset-x-0 bottom-[calc(68px+env(safe-area-inset-bottom)+12px)] z-40 mx-auto flex w-fit max-w-[calc(100vw-24px)] flex-wrap items-center gap-2 rounded-m border border-line bg-paper py-2 ps-4 pe-2 shadow-float md:bottom-6"
        >
          <span className="tnum me-1 text-[14px] font-medium text-ink" aria-live="polite">
            {selectedText(selectedRows.length)}
          </span>
          {bulkActions(selectedRows, clearSelection)}
          <IconButton size="s" label="בטל בחירה" onClick={clearSelection}>
            <X className="size-4" />
          </IconButton>
        </div>
      )}
    </div>
  );
}

function ActiveBar() {
  return <span aria-hidden className="absolute inset-y-1.5 start-0 w-[3px] rounded-e-full bg-bag" />;
}

/* ── The filter bar ───────────────────────────────────────────────────── */

function FilterBar<T>({
  state,
  search,
  quickFilters,
  quickLabel = 'סינון מהיר',
  moreFilters,
  moreFiltersCount,
  activeFilters,
  toolbar,
  toolbarInline,
  label,
}: DataTableProps<T>) {
  if (!search && !quickFilters?.length && !moreFilters && !toolbar && !activeFilters?.length) return null;
  const showActive = Boolean(activeFilters?.length) || Boolean(state?.isFiltered);
  return (
    <div className="mb-4 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {search && state && (
          <div className="relative w-full sm:w-80">
            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-2" aria-hidden />
            <Input
              type="search"
              data-page-filter={search.pageFilter === false ? undefined : true}
              value={state.q}
              onChange={(e) => state.setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && state.q) {
                  e.preventDefault();
                  e.stopPropagation();
                  state.setQ('');
                }
              }}
              placeholder={search.placeholder}
              aria-label={search.label ?? `סינון ${label}`}
              className="ps-9 [&::-webkit-search-cancel-button]:hidden"
            />
            {search.pageFilter !== false && (
              <span className="pointer-events-none absolute end-2.5 top-1/2 hidden -translate-y-1/2 sm:block">
                <kbd className="kbd">/</kbd>
              </span>
            )}
          </div>
        )}
        {quickFilters && quickFilters.length > 0 && state && (
          // One scrolling row on a phone (ITM-7), wrapping from sm up.
          <div
            className="-mx-4 flex max-w-[calc(100%+2rem)] gap-2 overflow-x-auto px-4 sm:mx-0 sm:max-w-none sm:flex-wrap sm:overflow-visible sm:px-0"
            role="group"
            aria-label={quickLabel}
          >
            {quickFilters.map((f) => {
              const cur = state.filters[f.param] ?? null;
              const active = cur === f.value;
              return (
                <FilterChip
                  key={`${f.param}=${f.value ?? ''}`}
                  active={active}
                  count={f.count}
                  onClick={() => state.setFilter(f.param, active && f.value !== null ? null : f.value)}
                >
                  {f.label}
                </FilterChip>
              );
            })}
          </div>
        )}
        {moreFilters && (
          <P.Root>
            <P.Trigger asChild>
              <button
                type="button"
                className={cx(
                  'inline-flex h-8 items-center gap-1.5 rounded-s border px-3 text-[13px] font-medium whitespace-nowrap transition-colors',
                  moreFiltersCount ? 'border-ink bg-ink text-on-accent' : 'border-control bg-paper text-ink hover:bg-mist',
                )}
              >
                <SlidersHorizontal className="size-3.5" aria-hidden />
                סינון
                {moreFiltersCount ? <span className="tnum text-[12px] text-on-accent/75">{moreFiltersCount}</span> : null}
              </button>
            </P.Trigger>
            <P.Portal>
              <P.Content
                align="start"
                sideOffset={6}
                collisionPadding={12}
                className="anim-pop z-50 w-[min(360px,calc(100vw-24px))] rounded-m border border-line bg-paper p-4 shadow-float"
              >
                <div className="flex flex-col gap-3">{moreFilters}</div>
              </P.Content>
            </P.Portal>
          </P.Root>
        )}
        {toolbar && <div className={cx(!toolbarInline && 'ms-auto', 'flex flex-wrap items-center gap-2')}>{toolbar}</div>}
      </div>
      {showActive && (
        <div className="flex flex-wrap items-center gap-2" aria-label="סינונים פעילים">
          {activeFilters?.map((f) => (
            <span
              key={f.param ?? f.label}
              className="inline-flex h-7 items-center gap-0.5 rounded-s bg-bag-tint ps-2.5 pe-0.5 text-[12.5px] font-medium text-bag"
            >
              {f.label}
              <button
                type="button"
                aria-label={`הסר סינון: ${f.label}`}
                title="הסר"
                className="inline-flex size-6 items-center justify-center rounded-s hover:bg-bag/10"
                onClick={() => (f.onRemove ? f.onRemove() : f.param && state?.setFilter(f.param, null))}
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </span>
          ))}
          {state?.isFiltered && (
            <Button variant="quiet" size="s" className="!h-7 !px-2" onClick={state.clearAll}>
              נקה הכול
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
