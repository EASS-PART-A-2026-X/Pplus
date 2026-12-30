import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ArrowDownToLine, ArrowUpFromLine, ChevronDown, Download, Undo2 } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, unwrap, type DocKind, type DocSummary, type Item, type Move } from '@/api/client';
import { useAllItems, useDocIndex, useItem, useLookups } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { useTableState, type ActiveFilter } from '@/components/data-table';
import { ItemPicker } from '@/components/item-picker';
import { Button, Field, FilterChip, Input, PageHeader } from '@/components/ui';
import { shortName, unitFactor } from '@/features/explain';
import { BalanceEquation } from '@/features/moves/balance-equation';
import { dayHeading } from '@/features/moves/day-label';
import { DirectionChips, type Direction } from '@/features/moves/direction-chips';
import { LedgerTable, type LedgerColumn } from '@/features/moves/ledger-table';
import { MovesToolbar, PanelSection, Segmented } from '@/features/moves/moves-toolbar';
import { StockCardButton } from '@/features/moves/stock-card-button';
import { cx } from '@/lib/cx';
import { downloadCsv } from '@/lib/csv';
import { datePresets, dayEnd, dayStart, rangeLabel, todayKey } from '@/lib/dates';
import { dayKey, fmtDate, fmtNum, fmtSigned, fmtTime, movesText, num, unitName } from '@/lib/format';
import { DOC_KIND } from '@/lib/labels';
import { matchesSearch } from '@/lib/table';
import { signedBase, withRunningBalance } from '@/lib/stock';
import { useMedia } from '@/lib/use-media';

type Look = ReturnType<typeof useLookups>;
type Page = { items: Move[]; next_cursor?: string | null };

/** One line of the ledger table: a move, a document folding several moves, or a stock-card balance. */
type Row =
  | { type: 'move'; key: string; move: Move; child?: boolean; after?: number }
  | { type: 'doc'; key: string; docId: string; moves: Move[]; open: boolean }
  | { type: 'balance'; key: 'opening' | 'closing'; label: string; value: number };

const FILTERS = ['kind', 'item', 'from', 'to', 'document'] as const;
/** Cap for the stock card's full fetch (200 × 40 = 8,000 moves of one item). */
const CARD_PAGES = 40;

const KINDS = [
  { value: null as string | null, label: 'כל הסוגים' },
  ...(['receipt', 'shipment', 'adjustment'] as const).map((k) => ({ value: k as string | null, label: DOC_KIND[k].many })),
];

/** The first move of a row: the one that dates it and names its document. */
const headMove = (r: Exclude<Row, { type: 'balance' }>) => (r.type === 'doc' ? r.moves[0]! : r.move);

/** The append-only ledger (02 §8). No edit, no delete: the only correction is a reversing document. */
export function MovesPage() {
  const t = useTableState({ filters: FILTERS });
  const [params, setParams] = useSearchParams();
  const { kind: kindParam, item: itemId, from = '', to = '', document: documentId } = t.filters;
  const kind = kindParam as DocKind | undefined;
  const phone = useMedia('(max-width: 767px)');
  const items = useAllItems().data;
  const look = useLookups();
  const itemFull = useItem(itemId).data;
  const docIndex = useDocIndex();
  const itemById = useMemo(() => new Map((items ?? []).map((i) => [i.id, i])), [items]);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [dir, setDir] = useState<Direction | null>(null);

  const fromIso = from ? dayStart(from).toISOString() : undefined;
  const toIso = to ? dayEnd(to).toISOString() : undefined;
  // One item = a stock card (MOV-4): every move of the item from `from` on, so the balance after
  // each one walks back exactly from today's on-hand.
  const cardMode = Boolean(itemId);
  // A single item or a single document has nothing to fold.
  const canGroup = !itemId && !documentId;
  const grouped = canGroup && params.get('group') !== '0';
  const setGrouped = (v: boolean) => {
    const next = new URLSearchParams(params);
    if (v) next.delete('group');
    else next.set('group', '0');
    setParams(next, { replace: true });
  };

  const ledger = useInfiniteQuery({
    queryKey: ['moves', 'ledger', { kind, from, to, documentId }],
    enabled: !cardMode,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      (await unwrap(
        api.GET('/api/v1/moves', {
          params: {
            query: {
              document_kind: kind,
              document_id: documentId,
              occurred_from: fromIso,
              occurred_to: toIso,
              cursor: pageParam,
              limit: 100,
            },
          },
        }),
      )) as Page,
    getNextPageParam: (l) => l.next_cursor ?? undefined,
  });

  const card = useQuery({
    queryKey: ['moves', 'card', itemId, from],
    enabled: cardMode,
    queryFn: async () => {
      const out: Move[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < CARD_PAGES; i++) {
        const p = (await unwrap(
          api.GET('/api/v1/moves', { params: { query: { item_id: itemId, occurred_from: fromIso, cursor, limit: 200 } } }),
        )) as Page;
        out.push(...p.items);
        if (!p.next_cursor) return { moves: out, complete: true };
        cursor = p.next_cursor;
      }
      return { moves: out, complete: false };
    },
  });

  // Display unit of the card's item: moves keep the unit they were entered in, balances are in base units.
  const factor = unitFactor(itemFull);
  const cardUnit = unitName(itemFull?.display_uom_code ?? 'unit', 2, true);

  /** Moves in view, newest first, with the balance after each one in card mode. */
  const { moves, balance } = useMemo(() => {
    if (!look.ready) return { moves: undefined, balance: null };
    if (!cardMode) {
      const all = ledger.data?.pages.flatMap((p) => p.items);
      return { moves: all?.map((m) => ({ move: m, after: undefined as number | undefined })), balance: null };
    }
    if (!card.data || !itemFull) return { moves: undefined, balance: null };
    const walked = withRunningBalance(card.data.moves, num(itemFull.stat.on_hand), look.internal);
    const inRange = walked.filter((r) => !toIso || r.move.occurred_at <= toIso);
    const newest = inRange[0];
    const oldest = inRange[inRange.length - 1];
    // Moves after `to` are the newest prefix of `walked`; the oldest of them sits just before the range.
    const firstAfter = walked[walked.length - inRange.length - 1];
    const closing = newest ? newest.after : firstAfter ? firstAfter.after - firstAfter.delta : num(itemFull.stat.on_hand);
    const opening = oldest ? oldest.after - oldest.delta : closing;
    let inn = 0;
    let out = 0;
    inRange.forEach((r) => {
      if (r.delta > 0) inn += r.delta;
      else out -= r.delta;
    });
    const shown = inRange.filter(
      (r) => (!kind || r.move.document_kind === kind) && (!documentId || r.move.document_id === documentId),
    );
    return {
      moves: shown.map((r) => ({ move: r.move, after: r.after })),
      balance: { opening, closing, in: inn, out, complete: card.data.complete },
    };
  }, [look, cardMode, ledger.data, card.data, itemFull, toIso, kind, documentId]);

  // Search by document number, partner or item, on the loaded moves (the API has no text search for moves).
  const searched = useMemo(() => {
    if (!moves) return undefined;
    if (!t.query) return moves;
    return moves.filter(({ move: m }) => {
      const it = itemById.get(m.item_id);
      const partnerId = docIndex.get(m.document_id)?.partner_id;
      const text = `${m.document_number ?? ''} ${partnerId ? (look.partner.get(partnerId) ?? '') : ''} ${it?.name_he ?? ''} ${it?.sku ?? ''}`;
      return matchesSearch(text, t.query);
    });
  }, [moves, t.query, itemById, docIndex, look.partner]);

  // In / out on the loaded moves, counted before the direction narrows them so both chips keep their numbers.
  const dirCounts = useMemo(() => {
    const c = { in: 0, out: 0 };
    if (!searched) return c;
    searched.forEach(({ move: m }) => {
      const s = signedBase(m, look.internal);
      if (s > 0) c.in += 1;
      else if (s < 0) c.out += 1;
    });
    return c;
  }, [searched, look.internal]);
  const view = useMemo(() => {
    if (!searched || !dir) return searched;
    return searched.filter(({ move: m }) => {
      const s = signedBase(m, look.internal);
      return dir === 'in' ? s > 0 : s < 0;
    });
  }, [searched, dir, look.internal]);

  // Reversal pairs: a move and the move that reverses it are linked both ways.
  const reversedBy = useMemo(() => {
    const m = new Map<string, Move>();
    moves?.forEach(({ move: r }) => r.reverses_move_id && m.set(r.reverses_move_id, r));
    return m;
  }, [moves]);

  // The move a reversal undoes, when it is loaded: the link target of "מבטל תנועה קודמת".
  const moveById = useMemo(() => new Map((moves ?? []).map(({ move: m }) => [m.id, m])), [moves]);

  const rows = useMemo<Row[] | undefined>(() => {
    if (!view) return undefined;
    const out: Row[] = [];
    if (!grouped) {
      view.forEach(({ move, after }) => out.push({ type: 'move', key: move.id, move, after }));
    } else {
      // Fold consecutive-or-not moves of one document into one row, in the order the newest appears (MOV-3).
      const byDoc = new Map<string, Move[]>();
      view.forEach(({ move }) => {
        const list = byDoc.get(move.document_id);
        if (list) list.push(move);
        else byDoc.set(move.document_id, [move]);
      });
      byDoc.forEach((list, docId) => {
        if (list.length === 1) {
          out.push({ type: 'move', key: list[0]!.id, move: list[0]! });
          return;
        }
        const isOpen = open.has(docId);
        out.push({ type: 'doc', key: `doc:${docId}`, docId, moves: list, open: isOpen });
        if (isOpen) list.forEach((m) => out.push({ type: 'move', key: m.id, move: m, child: true }));
      });
    }
    // Opening and closing rows frame the whole range; a search or a direction leaves rows that do not add up to them.
    if (balance && balance.complete && !t.query && !dir) {
      out.unshift({ type: 'balance', key: 'closing', label: 'יתרת סגירה', value: balance.closing });
      out.push({ type: 'balance', key: 'opening', label: 'יתרת פתיחה', value: balance.opening });
    }
    return out;
  }, [view, grouped, open, balance, t.query, dir]);

  const toggle = (docId: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(docId)) n.delete(docId);
      else n.add(docId);
      return n;
    });

  const singleWarehouse = look.internal.size <= 1;
  const isUndone = (r: Row) =>
    r.type === 'move' ? reversedBy.has(r.move.id) : r.type === 'doc' ? r.moves.every((m) => reversedBy.has(m.id)) : false;

  /** "+40 קר׳", the net of a folded document, or nothing for a balance row. */
  const qtyOf = (r: Row) => {
    if (r.type === 'balance') return null;
    if (r.type === 'doc') return <NetQty moves={r.moves} look={look} itemById={itemById} />;
    return <MoveQty move={r.move} look={look} item={itemById.get(r.move.item_id)} />;
  };
  const afterOf = (r: Row, phoneLabel = false) => {
    const v = r.type === 'balance' ? r.value : r.type === 'move' ? r.after : undefined;
    if (v === undefined) return null;
    return (
      <span className={cx(r.type === 'balance' ? 'font-semibold text-ink' : 'text-ink-2')} data-testid={r.type === 'balance' ? `balance-${r.key}` : undefined}>
        {phoneLabel && r.type !== 'balance' && 'יתרה '}
        <span className="ltr tnum">{fmtNum(Math.round((v / factor) * 1000) / 1000)}</span> {cardUnit}
      </span>
    );
  };
  const docOf = (r: Exclude<Row, { type: 'balance' }>, part?: 'link' | 'notes') => (
    <DocCell
      part={part}
      row={r}
      look={look}
      reversedBy={reversedBy}
      moveById={moveById}
      docOf={(id) => docIndex.get(id)}
    />
  );
  const routeOf = (r: Exclude<Row, { type: 'balance' }>) => {
    const m = headMove(r);
    return <Route move={m} look={look} doc={docIndex.get(m.document_id)} singleWarehouse={singleWarehouse} />;
  };
  const productOf = (r: Exclude<Row, { type: 'balance' }>) => {
    if (r.type === 'doc') return <DocItems row={r} itemById={itemById} onToggle={() => toggle(r.docId)} />;
    const rowItem = itemById.get(r.move.item_id);
    return (
      <span className={cx('flex min-w-0 items-center gap-1', r.child && 'border-s-2 border-line ps-3')}>
        <ItemLink item={rowItem} className="min-w-0" />
        {/* In a stock card every row is that product already; on a phone the picker is one tap away. */}
        {!cardMode && !phone && rowItem && (
          <StockCardButton itemName={shortName(rowItem.name_he)} onOpen={() => t.setFilter('item', rowItem.id)} />
        )}
      </span>
    );
  };

  const columns: LedgerColumn<Row>[] = [
    {
      id: 'time',
      header: 'שעה',
      className: 'w-16',
      cellClassName: () => 'tnum whitespace-nowrap text-[13px] !text-ink-3',
      cell: (r) => (r.type === 'balance' || (r.type === 'move' && r.child) ? null : fmtTime(headMove(r).occurred_at)),
    },
    {
      id: 'doc',
      header: 'מסמך',
      cellClassName: () => 'whitespace-nowrap',
      cell: (r) => {
        if (r.type === 'balance') return <span className="font-semibold text-ink">{r.label}</span>;
        if (r.type === 'move' && r.child) return null;
        return docOf(r);
      },
    },
    {
      id: 'route',
      header: singleWarehouse ? 'מאיפה / לאן' : 'מ ← אל',
      cellClassName: () => 'whitespace-nowrap text-ink-2',
      cell: (r) => (r.type === 'balance' || (r.type === 'move' && r.child) ? null : routeOf(r)),
    },
  ];
  if (!cardMode)
    columns.push({
      id: 'item',
      header: 'מוצר',
      className: 'max-w-[380px]',
      cell: (r) => (r.type === 'balance' ? null : productOf(r)),
    });
  columns.push({
    id: 'qty',
    header: 'כמות',
    num: true,
    className: 'w-32',
    cellClassName: (r) => cx('font-medium', isUndone(r) && '!text-ink-3 line-through'),
    cell: qtyOf,
  });
  if (cardMode)
    columns.push({
      id: 'after',
      header: 'יתרה אחרי',
      num: true,
      className: 'w-32',
      title: 'המלאי במחסן אחרי התנועה',
      cell: (r) => afterOf(r),
    });

  /** A row on a phone: what moved and how much on top, the document and the other side under it. */
  const phoneCell = (r: Row): ReactNode => {
    if (r.type === 'balance')
      return (
        <div className="flex items-baseline justify-between gap-3 px-2">
          <span className="font-semibold text-ink">{r.label}</span>
          {afterOf(r)}
        </div>
      );
    const child = r.type === 'move' && r.child;
    const undone = isUndone(r);
    const title = cardMode ? docOf(r, 'link') : productOf(r);
    return (
      <div className={cx('flex items-start gap-3 px-2', child && 'ps-4')}>
        <div className="min-w-0 flex-1">
          <div className="min-w-0 text-[15px] font-medium text-ink">{title}</div>
          {!child && (
            <>
              <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-[13px] text-ink-2">
                {!cardMode && (
                  <>
                    {docOf(r, 'link')}
                    <span aria-hidden className="text-ink-3">
                      ·
                    </span>
                  </>
                )}
                {routeOf(r)}
              </div>
              <div className="mt-0.5 text-[12.5px] empty:hidden">{docOf(r, 'notes')}</div>
            </>
          )}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-0.5">
          <span data-col="qty" className={cx('text-[15px] font-medium whitespace-nowrap', undone && '!text-ink-3 line-through')}>
            {qtyOf(r)}
          </span>
          {cardMode ? (
            <span className="text-[12.5px] whitespace-nowrap">{afterOf(r, true)}</span>
          ) : (
            !child && <span className="tnum text-[12.5px] text-ink-3">{fmtTime(headMove(r).occurred_at)}</span>
          )}
        </div>
      </div>
    );
  };

  const today = todayKey();
  const dayOf = (r: Row) => (r.type === 'balance' ? `@${r.key}` : dayKey(headMove(r).occurred_at));
  const dayLabel = (key: string) => {
    if (key === '@closing') return dayHeading(to || today, today);
    if (key === '@opening') return from ? dayHeading(from, today) : { date: '—', name: 'תחילת התנועות' };
    return dayHeading(key, today);
  };

  const flat = view?.map((r) => r.move) ?? [];
  const exportCsv = () =>
    downloadCsv(
      'moves',
      ['תאריך', 'שעה', 'מק״ט', 'מוצר', 'כמות (בסיס)', 'כמות', 'יחידה', 'מ', 'אל', 'סיבה', 'מסמך', 'מבטל תנועה'],
      flat.map((m) => {
        const it = itemById.get(m.item_id);
        const s = signedBase(m, look.internal);
        return [
          fmtDate(m.occurred_at),
          fmtTime(m.occurred_at),
          it?.sku,
          it?.name_he,
          s,
          Math.sign(s) * num(m.qty_display),
          m.uom_code,
          look.location.get(m.location_from_id)?.name,
          look.location.get(m.location_to_id)?.name,
          m.reason_code ? look.reason.get(m.reason_code)?.name_he : '',
          m.document_number,
          m.reverses_move_id ?? '',
        ];
      }),
    );

  const presets = datePresets();
  const activeFilters: ActiveFilter[] = [];
  const pickedItem = itemId ? itemById.get(itemId) : undefined;
  if (itemId) activeFilters.push({ param: 'item', label: `מוצר: ${pickedItem ? shortName(pickedItem.name_he) : '…'}` });
  if (from || to)
    activeFilters.push({ label: `תאריך: ${rangeLabel(from, to)}`, onRemove: () => t.setFilters({ from: null, to: null }) });
  if (documentId) {
    const d = docIndex.get(documentId);
    activeFilters.push({
      param: 'document',
      label: `מסמך: ${d ? `${DOC_KIND[d.kind].one} ${d.display_number ?? ''}` : 'אחד'}`,
    });
  }
  if (dir) activeFilters.push({ label: `כיוון: ${dir === 'in' ? 'נכנס' : 'יצא'}`, onRemove: () => setDir(null) });
  const clearAll = () => {
    t.clearAll();
    setDir(null);
  };

  const docCount = grouped && view ? new Set(view.map((r) => r.move.document_id)).size : null;
  const loading = cardMode ? card.isLoading || !itemFull : ledger.isLoading;
  const error = cardMode ? card.error : ledger.error;
  const hasMore = !cardMode && Boolean(ledger.hasNextPage);

  const picker = <ItemPicker value={itemId ?? null} onChange={(it) => t.setFilter('item', it.id)} label="מוצר לכרטסת" />;
  const viewControl = (
    <Segmented
      label="קבץ לפי מסמך"
      value={grouped ? 'docs' : 'rows'}
      onChange={(v) => setGrouped(v === 'docs')}
      disabled={!canGroup}
      title={canGroup ? undefined : 'בכרטסת מוצר או במסמך אחד כל תנועה בשורה משלה'}
      className={phone ? 'w-full' : undefined}
      options={[
        { value: 'rows', label: 'שורות', title: 'כל תנועה בשורה משלה' },
        { value: 'docs', label: 'מסמכים', title: 'שורה אחת לכל מסמך' },
      ]}
    />
  );

  return (
    <div className="page">
      <PageHeader
        title="תנועות מלאי"
        meta={cardMode ? 'כרטסת מוצר: כל תנועה עם היתרה אחריה.' : 'ספר התנועות. אין עריכה ואין מחיקה: טעות מתוקנת במסמך הפוך.'}
        overflow={[{ label: 'ייצוא CSV', icon: <Download aria-hidden />, onSelect: exportCsv, disabled: flat.length === 0 }]}
      />

      <MovesToolbar
        t={t}
        phone={phone}
        kind={
          <Segmented
            label="סוג מסמך"
            value={kind ?? null}
            onChange={(v) => t.setFilter('kind', v)}
            className={phone ? 'w-full' : undefined}
            options={KINDS}
          />
        }
        picker={picker}
        view={viewControl}
        dates={<DateInputs from={from} to={to} onChange={(f, tt) => t.setFilters({ from: f || null, to: tt || null })} />}
        panelCount={(phone && (from || to) ? 1 : 0) + (dir ? 1 : 0)}
        panel={
          <>
            <PanelSection title="כיוון">
              <DirectionChips value={dir} onChange={setDir} counts={dirCounts} />
            </PanelSection>
            <PanelSection title="תאריך">
              <DateFields from={from} to={to} presets={presets} inputs={phone} onChange={(f, tt) => t.setFilters({ from: f || null, to: tt || null })} />
            </PanelSection>
          </>
        }
        activeFilters={activeFilters}
        onClearAll={clearAll}
      />

      {cardMode && balance && itemFull && (
        <BalanceEquation
          itemId={itemFull.id}
          itemName={itemFull.name_he}
          unit={cardUnit}
          factor={factor}
          from={from}
          to={to}
          opening={balance.opening}
          inQty={balance.in}
          outQty={balance.out}
          closing={balance.closing}
          complete={balance.complete}
        />
      )}

      <LedgerTable<Row>
        label="תנועות"
        rows={rows}
        rowKey={(r) => r.key}
        dayOf={dayOf}
        dayLabel={dayLabel}
        columns={columns}
        phone={phone}
        phoneCell={phoneCell}
        loading={loading || !look.ready}
        error={error}
        onRetry={() => (cardMode ? card.refetch() : ledger.refetch())}
        empty="עוד אין תנועות. הן נוצרות כשרושמים קבלה, משלוח או התאמה."
        noResults="אין תנועות שמתאימות לסינון."
        filtered={t.isFiltered || Boolean(dir)}
        onClear={clearAll}
        onRowClick={(r) => (r.type === 'doc' ? () => toggle(r.docId) : undefined)}
        rowClassName={(r) =>
          cx(
            isUndone(r) && 'text-ink-3',
            r.type === 'move' && r.child && 'bg-mist/50',
            r.type === 'balance' && 'bg-mist/60',
          )
        }
      />

      {view && rows && rows.length > 0 && !loading && !error && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-ink-2">
          <span data-testid="moves-count" aria-live="polite">
            <span className="tnum">{movesText(view.length)}</span>
            {docCount !== null && (
              <>
                {' '}
                ב־<span className="tnum">{fmtNum(docCount)}</span> מסמכים
              </>
            )}
          </span>
          {hasMore ? (
            <Button variant="quiet" size="s" loading={ledger.isFetchingNextPage} onClick={() => ledger.fetchNextPage()}>
              טען עוד 100
            </Button>
          ) : (
            !cardMode && (
              <span className="text-ink-3">
                · {from ? 'אין תנועות מוקדמות יותר בטווח' : 'אין תנועות מוקדמות יותר'}
              </span>
            )
          )}
        </div>
      )}
    </div>
  );
}

const round = (v: number) => Math.round(v * 1000) / 1000;

function ItemLink({ item, className }: { item: Item | undefined; className?: string }) {
  if (!item) return <span className={className}>…</span>;
  return (
    <Link to={`/items/${item.id}`} className={cx('block truncate hover:text-bag hover:underline', className)}>
      <BidiText text={item.name_he.split(',')[0]!} />
    </Link>
  );
}

/**
 * The product cell of a folded document: "3 מוצרים ⌄" as the toggle, then the first names, so the
 * row reads like a one-product row (same start, same weight) and says what is inside before it opens.
 */
function DocItems({
  row: r,
  itemById,
  onToggle,
}: {
  row: Extract<Row, { type: 'doc' }>;
  itemById: Map<string, Item>;
  onToggle: () => void;
}) {
  const ids = [...new Set(r.moves.map((m) => m.item_id))];
  const names = ids.slice(0, 2).map((id) => itemById.get(id)?.name_he.split(',')[0] ?? '…');
  const count = ids.length === 1 ? 'מוצר אחד' : `${fmtNum(ids.length)} מוצרים`;
  const m = r.moves[0]!;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <button
        type="button"
        aria-expanded={r.open}
        // Starts with the text it shows (WCAG 2.5.3).
        aria-label={`${count}: ${r.open ? 'סגור' : 'פתח'} את ${movesText(r.moves.length)} של ${DOC_KIND[m.document_kind as DocKind]?.one} ${m.document_number ?? ''}`}
        onClick={onToggle}
        className="-ms-1 inline-flex shrink-0 items-center gap-1 rounded-s ps-1 pe-1.5 font-medium text-ink hover:bg-mist hover:text-bag"
      >
        {count}
        <ChevronDown className={cx('size-4 shrink-0 text-ink-2 transition-transform', r.open && 'rotate-180')} aria-hidden />
      </button>
      {!r.open && (
        <span className="min-w-0 truncate text-[13px] text-ink-3">
          {names.map((n, i) => (
            <span key={i}>
              {i > 0 && ', '}
              <BidiText text={n} />
            </span>
          ))}
          {ids.length > 2 && ` ועוד ${fmtNum(ids.length - 2)}`}
        </span>
      )}
    </span>
  );
}

/** The document a row came from, with its reversal links or its adjustment reason under it. */
function DocCell({
  row: r,
  look,
  reversedBy,
  moveById,
  docOf,
  part = 'all',
}: {
  row: Exclude<Row, { type: 'balance' }>;
  look: Look;
  reversedBy: Map<string, Move>;
  moveById: Map<string, Move>;
  docOf: (id: string) => DocSummary | undefined;
  /** On a phone the link and the notes go on separate lines, with the route between them. */
  part?: 'all' | 'link' | 'notes';
}) {
  const m = headMove(r);
  const undoneBy = r.type === 'doc' ? (r.moves.every((x) => reversedBy.has(x.id)) ? reversedBy.get(m.id) : undefined) : reversedBy.get(m.id);
  const mine = r.type === 'doc' ? r.moves : [r.move];
  const reverses = mine.every((x) => x.reverses_move_id);
  const origDocs = new Set(mine.map((x) => moveById.get(x.reverses_move_id ?? '')?.document_id));
  const origId = origDocs.size === 1 ? [...origDocs][0] : undefined;
  const origNo = origId ? (moveById.get(mine[0]!.reverses_move_id ?? '')?.document_number ?? docOf(origId)?.display_number) : undefined;
  const reason = r.type === 'move' && m.reason_code ? look.reason.get(m.reason_code)?.name_he : undefined;
  const link = (
    <Link to={`/documents/${m.document_id}`} className="whitespace-nowrap hover:text-bag hover:underline">
      {DOC_KIND[m.document_kind as DocKind]?.one} <span className="ltr tnum">{m.document_number}</span>
    </Link>
  );
  const undone = undoneBy && (
    <Link to={`/documents/${undoneBy.document_id}`} className="whitespace-nowrap text-[12.5px] text-danger hover:underline">
      בוטל ב-<span className="ltr tnum">{undoneBy.document_number}</span>
    </Link>
  );
  if (part === 'link') return link;
  const notes = reverses ? (
        <span data-testid="reversal-note" className="flex items-center gap-1 text-[12.5px] text-ink-2">
          <Undo2 className="size-3.5 shrink-0" aria-hidden />
          מבטל תנועה קודמת
          {origId && origNo && (
            <>
              {' · '}
              <Link to={`/documents/${origId}`} className="whitespace-nowrap hover:text-bag hover:underline">
                <span className="ltr tnum">{origNo}</span>
              </Link>
            </>
          )}
        </span>
      ) : reason ? (
        <span className="block text-[12.5px] text-ink-2">{reason}</span>
      ) : null;
  if (part === 'notes')
    return undone || notes ? (
      <span className="flex flex-wrap items-center gap-x-2">
        {undone}
        {notes}
      </span>
    ) : null;
  return (
    <span className="inline-flex flex-col">
      <span className="flex items-baseline gap-2 whitespace-nowrap">
        {link}
        {undone}
      </span>
      {notes}
    </span>
  );
}

/**
 * Stock that left through an adjustment (damage, loss, a count shortfall). It is drawn in danger so
 * the moves that explain missing stock stand out from ordinary shipments while scrolling.
 */
const isLoss = (kind: string, sign: number) => sign < 0 && kind === 'adjustment';

/** "+40 קר׳": sign, number, unit and nothing else. Reason and reversal live in the document cell. */
function MoveQty({ move: m, look, item }: { move: Move; look: Look; item: Item | undefined }) {
  const s = Math.sign(signedBase(m, look.internal));
  const loss = isLoss(m.document_kind, s);
  return (
    <span title={`${fmtNum(m.qty_base)} ${unitName(item?.base_uom_code ?? 'unit', 2, true)} · מקדם ${m.uom_factor_snapshot}`}>
      <span className={cx(loss ? 'text-danger' : s > 0 ? 'text-bag' : 'text-ink')}>
        <span dir="ltr">{fmtSigned(s * num(m.qty_display))}</span>{' '}
        <span className="font-normal text-ink-2">{unitName(m.uom_code, num(m.qty_display), true)}</span>
      </span>
    </span>
  );
}

/** A document's net: in its one unit when every line shares it, else in the shared base unit. */
function NetQty({ moves, look, itemById }: { moves: Move[]; look: Look; itemById: Map<string, Item> }) {
  const sameUnit = moves.every((m) => m.uom_code === moves[0]!.uom_code);
  const bases = new Set(moves.map((m) => itemById.get(m.item_id)?.base_uom_code ?? 'unit'));
  let total = 0;
  moves.forEach((m) => {
    const s = Math.sign(signedBase(m, look.internal));
    total += s * num(sameUnit ? m.qty_display : m.qty_base);
  });
  if (!sameUnit && bases.size > 1) return <span className="text-ink-3">יחידות שונות</span>;
  const code = sameUnit ? moves[0]!.uom_code : [...bases][0]!;
  return (
    <span
      className={cx(isLoss(moves[0]!.document_kind, total) ? 'text-danger' : total > 0 ? 'text-bag' : 'text-ink')}
      title={sameUnit ? undefined : 'סכום ביחידת בסיס'}
    >
      <span dir="ltr">{fmtSigned(round(total))}</span>{' '}
      <span className="font-normal text-ink-2">{unitName(code, 2, true)}</span>
    </span>
  );
}

/**
 * With one warehouse only the outside party matters: "מ־פלסטופק" / "אל עיריית חולון" (MOV-5).
 * With several, the full "מחסן א ← מחסן ב". The partner's name stands in for the generic
 * supplier/customer location.
 */
function Route({ move: m, look, doc, singleWarehouse }: { move: Move; look: Look; doc: DocSummary | undefined; singleWarehouse: boolean }) {
  const name = (id: string) => {
    const loc = look.location.get(id);
    if (!loc) return '';
    if ((loc.kind === 'supplier' || loc.kind === 'customer') && doc?.partner_id) return look.partner.get(doc.partner_id) ?? loc.name;
    return loc.name;
  };
  const into = look.internal.has(m.location_to_id);
  const outOf = look.internal.has(m.location_from_id);
  if (!singleWarehouse || into === outOf) return <>{`${name(m.location_from_id)} ← ${name(m.location_to_id)}`}</>;
  const icon: ReactNode = into ? (
    <ArrowDownToLine className="size-3.5 shrink-0 text-bag" aria-hidden />
  ) : (
    <ArrowUpFromLine className="size-3.5 shrink-0" aria-hidden />
  );
  return (
    <span className="inline-flex items-center gap-1.5">
      {icon}
      {into ? `מ־${name(m.location_from_id)}` : `אל ${name(m.location_to_id)}`}
    </span>
  );
}

function DateFields({
  from,
  to,
  presets,
  inputs,
  onChange,
}: {
  from: string;
  to: string;
  presets: ReturnType<typeof datePresets>;
  /** Also show the two date inputs (a phone; wide screens have them inline in the toolbar). */
  inputs: boolean;
  onChange: (from: string, to: string) => void;
}) {
  return (
    <>
      <div className="flex flex-wrap gap-2" role="group" aria-label="טווח מהיר">
        {presets.map((p) => {
          const active = p.from === from && p.to === to;
          return (
            <FilterChip key={p.id} active={active} onClick={() => (active ? onChange('', '') : onChange(p.from, p.to))}>
              {p.label}
            </FilterChip>
          );
        })}
      </div>
      {inputs && (
      <div className="grid grid-cols-2 gap-3">
        <Field label="מתאריך" htmlFor="mv-from">
          <Input id="mv-from" type="date" value={from} max={to || undefined} onChange={(e) => onChange(e.target.value, to)} />
        </Field>
        <Field label="עד תאריך" htmlFor="mv-to">
          <Input id="mv-to" type="date" value={to} min={from || undefined} onChange={(e) => onChange(from, e.target.value)} />
        </Field>
      </div>
      )}
    </>
  );
}

/** The date range inline in the wide toolbar, beside the product picker. */
function DateInputs({ from, to, onChange }: { from: string; to: string; onChange: (from: string, to: string) => void }) {
  return (
    <div role="group" aria-label="טווח תאריכים" className="flex shrink-0 items-center gap-2">
      <label className="flex items-center gap-1.5 text-[13px] text-ink-2">
        מתאריך
        <Input type="date" value={from} max={to || undefined} onChange={(e) => onChange(e.target.value, to)} className="w-[9.5rem]" />
      </label>
      <label className="flex items-center gap-1.5 text-[13px] text-ink-2">
        עד תאריך
        <Input type="date" value={to} min={from || undefined} onChange={(e) => onChange(from, e.target.value)} className="w-[9.5rem]" />
      </label>
    </div>
  );
}
