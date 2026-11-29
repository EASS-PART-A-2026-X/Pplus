import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import * as DM from '@radix-ui/react-dropdown-menu';
import * as P from '@radix-ui/react-popover';
import { ArrowDownToLine, ArrowUpFromLine, ChevronDown, Download, MoreHorizontal, Search, SlidersHorizontal, Undo2, X } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, unwrap, type DocKind, type DocSummary, type Item, type Move } from '@/api/client';
import { useAllItems, useDocIndex, useItem, useLookups } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { DataTable, useTableState, type ActiveFilter, type Column } from '@/components/data-table';
import { ItemPicker } from '@/components/item-picker';
import { Button, Field, FilterChip, Input, PageHeader } from '@/components/ui';
import { shortName, unitFactor } from '@/features/explain';
import { cx } from '@/lib/cx';
import { downloadCsv } from '@/lib/csv';
import { datePresets, dayEnd, dayStart, rangeLabel } from '@/lib/dates';
import { fmtDate, fmtNum, fmtSigned, fmtTime, movesText, num, unitName } from '@/lib/format';
import { DOC_KIND } from '@/lib/labels';
import { matchesSearch } from '@/lib/table';
import { signedBase, withRunningBalance } from '@/lib/stock';

type Look = ReturnType<typeof useLookups>;
type Page = { items: Move[]; next_cursor?: string | null };

/** One line of the ledger table: a move, a document folding several moves, or a stock-card balance. */
type Row =
  | { type: 'move'; key: string; move: Move; child?: boolean; after?: number }
  | { type: 'doc'; key: string; docId: string; moves: Move[]; open: boolean }
  | { type: 'balance'; key: string; label: string; at: string | null; value: number };

const FILTERS = ['kind', 'item', 'from', 'to', 'document'] as const;
/** Cap for the stock card's full fetch (200 × 40 = 8,000 moves of one item). */
const CARD_PAGES = 40;

/** The append-only ledger (02 §8). No edit, no delete: the only correction is a reversing document. */
export function MovesPage() {
  const t = useTableState({ filters: FILTERS });
  const [params, setParams] = useSearchParams();
  const { kind: kindParam, item: itemId, from = '', to = '', document: documentId } = t.filters;
  const kind = kindParam as DocKind | undefined;
  const items = useAllItems().data;
  const look = useLookups();
  const itemFull = useItem(itemId).data;
  const docIndex = useDocIndex();
  const itemById = useMemo(() => new Map((items ?? []).map((i) => [i.id, i])), [items]);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());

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

  // Reversal pairs: a move and the move that reverses it are linked both ways.
  const reversedBy = useMemo(() => {
    const m = new Map<string, Move>();
    moves?.forEach(({ move: r }) => r.reverses_move_id && m.set(r.reverses_move_id, r));
    return m;
  }, [moves]);

  // The move a reversal undoes, when it is loaded: the link target of "מבטל תנועה קודמת".
  const moveById = useMemo(() => new Map((moves ?? []).map(({ move: m }) => [m.id, m])), [moves]);

  const rows = useMemo<Row[] | undefined>(() => {
    if (!searched) return undefined;
    const out: Row[] = [];
    if (!grouped) {
      searched.forEach(({ move, after }) => out.push({ type: 'move', key: move.id, move, after }));
    } else {
      // Fold consecutive-or-not moves of one document into one row, in the order the newest appears (MOV-3).
      const byDoc = new Map<string, Move[]>();
      searched.forEach(({ move }) => {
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
    if (balance && balance.complete && !t.query) {
      out.unshift({ type: 'balance', key: 'closing', label: 'יתרת סגירה', at: to || null, value: balance.closing });
      out.push({ type: 'balance', key: 'opening', label: 'יתרת פתיחה', at: from || null, value: balance.opening });
    }
    return out;
  }, [searched, grouped, open, balance, t.query, from, to]);

  const toggle = (docId: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(docId)) n.delete(docId);
      else n.add(docId);
      return n;
    });

  const singleWarehouse = look.internal.size <= 1;
  const columns = useMemo<Column<Row>[]>(() => {
    const docOf = (id: string) => docIndex.get(id);
    const cols: Column<Row>[] = [
      {
        id: 'time',
        header: 'זמן',
        cellClassName: 'tnum whitespace-nowrap text-ink-2',
        cell: (r) => {
          if (r.type === 'balance') return r.at ? fmtDate(dayStart(r.at)) : r.key === 'closing' ? 'היום' : 'תחילת התנועות';
          const m = r.type === 'doc' ? r.moves[0]! : r.move;
          const when = (
            <>
              {fmtDate(m.occurred_at)} <span className="text-ink-3">{fmtTime(m.occurred_at)}</span>
            </>
          );
          if (r.type === 'doc')
            return (
              <button
                type="button"
                aria-expanded={r.open}
                // Starts with the date and time it shows (WCAG 2.5.3).
                aria-label={`${fmtDate(m.occurred_at)} ${fmtTime(m.occurred_at)}: ${r.open ? 'סגור' : 'פתח'} את ${movesText(r.moves.length)} של ${DOC_KIND[m.document_kind as DocKind]?.one} ${m.document_number ?? ''}`}
                onClick={() => toggle(r.docId)}
                className="-ms-1 inline-flex items-center gap-1 rounded-s ps-1 pe-1 hover:text-ink"
              >
                <ChevronDown className={cx('size-4 shrink-0 transition-transform', !r.open && 'rotate-90')} aria-hidden />
                <span>{when}</span>
              </button>
            );
          return <span className={cx(r.child && 'ps-6')}>{when}</span>;
        },
      },
      {
        id: 'item',
        header: 'מוצר',
        className: 'max-w-[360px]',
        cell: (r) => {
          if (r.type === 'balance') return <span className="font-semibold text-ink">{r.label}</span>;
          if (r.type === 'doc') {
            const n = new Set(r.moves.map((m) => m.item_id)).size;
            return (
              <button type="button" onClick={() => toggle(r.docId)} className="font-medium text-ink hover:text-bag" tabIndex={-1}>
                {n === 1 ? 'מוצר אחד' : `${fmtNum(n)} מוצרים`}
              </button>
            );
          }
          return <ItemLink item={itemById.get(r.move.item_id)} className={cx(r.child && 'ps-6')} />;
        },
      },
      {
        id: 'qty',
        header: 'כמות',
        num: true,
        cellClassName: (r) =>
          cx(
            'font-medium whitespace-nowrap',
            r.type === 'move' && reversedBy.has(r.move.id) && '!text-ink-3 line-through',
            r.type === 'doc' && r.moves.every((m) => reversedBy.has(m.id)) && '!text-ink-3 line-through',
          ),
        cell: (r) => {
          if (r.type === 'balance') return null;
          if (r.type === 'doc') return <NetQty moves={r.moves} look={look} itemById={itemById} />;
          return <MoveQty move={r.move} look={look} item={itemById.get(r.move.item_id)} />;
        },
      },
    ];
    if (cardMode)
      cols.push({
        id: 'after',
        header: 'יתרה אחרי',
        num: true,
        title: 'המלאי במחסן אחרי התנועה',
        cellClassName: 'whitespace-nowrap',
        cell: (r) => {
          const v = r.type === 'balance' ? r.value : r.type === 'move' ? r.after : undefined;
          if (v === undefined) return null;
          return (
            <span className={cx(r.type === 'balance' ? 'font-semibold text-ink' : 'text-ink-2')} data-testid={r.type === 'balance' ? `balance-${r.key}` : undefined}>
              <span className="ltr tnum">{fmtNum(Math.round((v / factor) * 1000) / 1000)}</span> {cardUnit}
            </span>
          );
        },
      });
    cols.push(
      {
        id: 'route',
        header: singleWarehouse ? 'מאיפה / לאן' : 'מ ← אל',
        cellClassName: 'whitespace-nowrap text-ink-2',
        cell: (r) => {
          if (r.type === 'balance') return null;
          const m = r.type === 'doc' ? r.moves[0]! : r.move;
          if (r.type === 'move' && r.child) return null;
          return <Route move={m} look={look} doc={docOf(m.document_id)} singleWarehouse={singleWarehouse} />;
        },
      },
      {
        id: 'doc',
        header: 'מסמך',
        cellClassName: 'whitespace-nowrap',
        cell: (r) => {
          if (r.type === 'balance') return null;
          if (r.type === 'move' && r.child) return null;
          const m = r.type === 'doc' ? r.moves[0]! : r.move;
          const undoneBy = r.type === 'doc' ? (r.moves.every((x) => reversedBy.has(x.id)) ? reversedBy.get(m.id) : undefined) : reversedBy.get(m.id);
          const mine = r.type === 'doc' ? r.moves : [r.move];
          const reverses = mine.every((x) => x.reverses_move_id);
          const origDocs = new Set(mine.map((x) => moveById.get(x.reverses_move_id ?? '')?.document_id));
          const origId = origDocs.size === 1 ? [...origDocs][0] : undefined;
          const origNo = origId ? (moveById.get(mine[0]!.reverses_move_id ?? '')?.document_number ?? docOf(origId)?.display_number) : undefined;
          const reason = r.type === 'move' && m.reason_code ? look.reason.get(m.reason_code)?.name_he : undefined;
          return (
            <>
              <Link to={`/documents/${m.document_id}`} className="hover:text-bag hover:underline">
                {DOC_KIND[m.document_kind as DocKind]?.one} <span className="ltr tnum">{m.document_number}</span>
              </Link>
              {undoneBy && (
                <Link to={`/documents/${undoneBy.document_id}`} className="ms-2 whitespace-nowrap text-[12.5px] text-danger hover:underline">
                  בוטל ב-<span className="ltr tnum">{undoneBy.document_number}</span>
                </Link>
              )}
              {reverses ? (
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
              ) : null}
            </>
          );
        },
      },
      {
        id: 'base',
        header: 'ביחידת בסיס',
        num: true,
        className: 'hidden @min-[1100px]:table-cell',
        cellClassName: 'text-ink-2 whitespace-nowrap',
        cell: (r) => {
          if (r.type !== 'move') return null;
          const m = r.move;
          const s = Math.sign(signedBase(m, look.internal));
          return (
            <span title={`מקדם ${m.uom_factor_snapshot}`}>
              <span dir="ltr">{fmtSigned(s * num(m.qty_base))}</span> {unitName(itemById.get(m.item_id)?.base_uom_code ?? 'unit', 2, true)}
            </span>
          );
        },
      },
    );
    return cols;
    // toggle is stable in behaviour (setState updater); the rest are the inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docIndex, itemById, look, reversedBy, moveById, cardMode, factor, cardUnit, singleWarehouse]);

  const flat = searched?.map((r) => r.move) ?? [];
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

  const docCount = grouped && searched ? new Set(searched.map((r) => r.move.document_id)).size : null;
  const loading = cardMode ? card.isLoading || !itemFull : ledger.isLoading;
  const error = cardMode ? card.error : ledger.error;

  return (
    <div className="page">
      <PageHeader
        title="תנועות מלאי"
        meta={cardMode ? 'כרטסת מוצר: כל תנועה עם היתרה אחריה.' : 'ספר התנועות. אין עריכה ואין מחיקה: טעות מתוקנת במסמך הפוך.'}
      />

      <MovesToolbar
        t={t}
        kind={kind}
        itemId={itemId}
        grouped={grouped}
        canGroup={canGroup}
        onGroup={setGrouped}
        onExport={exportCsv}
        canExport={flat.length > 0}
        activeFilters={activeFilters}
        dates={
          <DateFields from={from} to={to} presets={presets} onChange={(f, tt) => t.setFilters({ from: f || null, to: tt || null })} />
        }
        dateCount={from || to ? 1 : 0}
        onPickItem={(id) => t.setFilter('item', id)}
      />

      <DataTable<Row>
        label="תנועות"
        rows={rows}
        columns={columns}
        rowKey={(r) => r.key}
        state={t}
        dense
        minWidth={760}
        pageSize={0}
        loading={loading || !look.ready}
        error={error}
        onRetry={() => (cardMode ? card.refetch() : ledger.refetch())}
        empty="עוד אין תנועות. הן נוצרות כשרושמים קבלה, משלוח או התאמה."
        noResults="אין תנועות שמתאימות לסינון."
        rowClassName={(r) =>
          cx(
            r.type === 'move' && reversedBy.has(r.move.id) && 'text-ink-3',
            r.type === 'move' && r.child && 'bg-mist/50',
            r.type === 'doc' && 'font-medium',
            r.type === 'balance' && 'bg-mist/60',
          )
        }
        loadMore={
          cardMode
            ? undefined
            : {
                hasMore: Boolean(ledger.hasNextPage),
                loading: ledger.isFetchingNextPage,
                onLoadMore: () => ledger.fetchNextPage(),
                label: 'טען עוד 100',
              }
        }
        footer={
          searched && (
            <span data-testid="moves-count">
              <span className="tnum">{movesText(searched.length)}</span>
              {docCount !== null && <> ב־<span className="tnum">{fmtNum(docCount)}</span> מסמכים</>}
              {balance && (
                <>
                  {' · '}
                  נכנס <span className="ltr tnum">{fmtNum(round(balance.in / factor))}</span> {cardUnit}
                  {' · '}
                  יצא <span className="ltr tnum">{fmtNum(round(balance.out / factor))}</span> {cardUnit}
                  {' · '}
                  נטו <span className="ltr tnum">{fmtSigned(round((balance.in - balance.out) / factor))}</span>
                </>
              )}
              {balance && !balance.complete && <> · יותר מדי תנועות לחישוב יתרה; צמצם את הטווח</>}
            </span>
          )
        }
      />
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

/** "+40 קר׳": sign, number, unit and nothing else. Reason and reversal live in the document cell. */
function MoveQty({ move: m, look, item }: { move: Move; look: Look; item: Item | undefined }) {
  const s = Math.sign(signedBase(m, look.internal));
  return (
    <span title={`${fmtNum(m.qty_base)} ${unitName(item?.base_uom_code ?? 'unit', 2, true)} · מקדם ${m.uom_factor_snapshot}`}>
      <span className={cx(s > 0 ? 'text-bag' : 'text-ink')}>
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
    <span className={cx(total > 0 ? 'text-bag' : 'text-ink')} title={sameUnit ? undefined : 'סכום ביחידת בסיס'}>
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
  onChange,
}: {
  from: string;
  to: string;
  presets: ReturnType<typeof datePresets>;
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
      <div className="grid grid-cols-2 gap-3">
        <Field label="מתאריך" htmlFor="mv-from">
          <Input id="mv-from" type="date" value={from} max={to || undefined} onChange={(e) => onChange(e.target.value, to)} />
        </Field>
        <Field label="עד תאריך" htmlFor="mv-to">
          <Input id="mv-to" type="date" value={to} min={from || undefined} onChange={(e) => onChange(from, e.target.value)} />
        </Field>
      </div>
    </>
  );
}

const KINDS = [
  { value: null as string | null, label: 'כל הסוגים' },
  ...(['receipt', 'shipment', 'adjustment'] as const).map((k) => ({ value: k as string | null, label: DOC_KIND[k].many })),
];

/**
 * Two rows (ADM-P1-3). Row 1: search, product picker, group-by segmented control, export menu.
 * Row 2: document-type chips, date range, the active filters and one "נקה סינון" for all of them.
 */
function MovesToolbar({
  t,
  kind,
  itemId,
  grouped,
  canGroup,
  onGroup,
  onExport,
  canExport,
  activeFilters,
  dates,
  dateCount,
  onPickItem,
}: {
  t: ReturnType<typeof useTableState>;
  kind: string | undefined;
  itemId: string | undefined;
  grouped: boolean;
  canGroup: boolean;
  onGroup: (v: boolean) => void;
  onExport: () => void;
  canExport: boolean;
  activeFilters: ActiveFilter[];
  dates: ReactNode;
  dateCount: number;
  onPickItem: (id: string) => void;
}) {
  const seg = (on: boolean) =>
    cx(
      'inline-flex h-8 items-center rounded-s px-3 text-[13px] font-medium whitespace-nowrap transition-colors disabled:text-ink-3',
      on ? 'bg-ink text-on-accent' : 'text-ink hover:bg-mist disabled:hover:bg-transparent',
    );
  return (
    <div className="mb-4 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-2" aria-hidden />
          <Input
            type="search"
            data-page-filter
            value={t.q}
            onChange={(e) => t.setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && t.q) {
                e.preventDefault();
                e.stopPropagation();
                t.setQ('');
              }
            }}
            placeholder="מספר מסמך, שותף או מוצר"
            aria-label="חיפוש בתנועות"
            className="ps-9 [&::-webkit-search-cancel-button]:hidden"
          />
          <span className="pointer-events-none absolute end-2.5 top-1/2 hidden -translate-y-1/2 sm:block">
            <kbd className="kbd">/</kbd>
          </span>
        </div>
        <div className="w-full sm:w-60">
          <ItemPicker value={itemId ?? null} onChange={(it) => onPickItem(it.id)} label="מוצר לכרטסת" />
        </div>
        <div
          role="group"
          aria-label="קבץ לפי מסמך"
          title={canGroup ? undefined : 'בכרטסת מוצר או במסמך אחד כל תנועה בשורה משלה'}
          className="inline-flex items-center gap-0.5 rounded-s border border-control bg-paper p-0.5"
        >
          <button type="button" aria-pressed={!grouped} disabled={!canGroup} onClick={() => onGroup(false)} className={seg(!grouped)}>
            שורות
          </button>
          <button type="button" aria-pressed={grouped} disabled={!canGroup} onClick={() => onGroup(true)} className={seg(grouped)}>
            מסמכים
          </button>
        </div>
        <DM.Root>
          <DM.Trigger asChild>
            <Button className="data-[state=open]:bg-mist" icon={<MoreHorizontal className="size-4" aria-hidden />}>
              ייצוא
            </Button>
          </DM.Trigger>
          <DM.Portal>
            <DM.Content align="end" sideOffset={6} collisionPadding={12} className="anim-pop z-50 min-w-52 rounded-m border border-line bg-paper p-1 shadow-float">
              <DM.Item
                disabled={!canExport}
                onSelect={onExport}
                className="flex h-10 cursor-pointer items-center gap-3 rounded-s px-3 text-[14px] text-ink outline-none data-[disabled]:cursor-default data-[disabled]:text-ink-3 data-[highlighted]:bg-mist [&_svg]:size-4 [&_svg]:text-ink-2"
              >
                <Download aria-hidden />
                ייצוא CSV
              </DM.Item>
            </DM.Content>
          </DM.Portal>
        </DM.Root>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-2" role="group" aria-label="סוג מסמך">
          {KINDS.map((k) => {
            const active = (kind ?? null) === k.value;
            return (
              <FilterChip key={k.value ?? 'all'} active={active} onClick={() => t.setFilter('kind', active && k.value !== null ? null : k.value)}>
                {k.label}
              </FilterChip>
            );
          })}
        </div>
        <P.Root>
          <P.Trigger asChild>
            <button
              type="button"
              className={cx(
                'inline-flex h-8 items-center gap-1.5 rounded-s border px-3 text-[13px] font-medium whitespace-nowrap transition-colors',
                dateCount ? 'border-ink bg-ink text-on-accent' : 'border-control bg-paper text-ink hover:bg-mist',
              )}
            >
              <SlidersHorizontal className="size-3.5" aria-hidden />
              סינון
            </button>
          </P.Trigger>
          <P.Portal>
            <P.Content align="start" sideOffset={6} collisionPadding={12} className="anim-pop z-50 w-[min(360px,calc(100vw-24px))] rounded-m border border-line bg-paper p-4 shadow-float">
              <div className="flex flex-col gap-3">{dates}</div>
            </P.Content>
          </P.Portal>
        </P.Root>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="סינונים פעילים">
          {activeFilters.map((f) => (
            <span key={f.param ?? f.label} className="inline-flex h-7 items-center gap-0.5 rounded-s bg-bag-tint ps-2.5 pe-0.5 text-[12.5px] font-medium text-bag">
              {f.label}
              <button
                type="button"
                aria-label={`הסר סינון: ${f.label}`}
                title="הסר"
                className="inline-flex size-6 items-center justify-center rounded-s hover:bg-bag/10"
                onClick={() => (f.onRemove ? f.onRemove() : f.param && t.setFilter(f.param, null))}
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </span>
          ))}
        </div>
        {t.isFiltered && (
          <Button variant="quiet" size="s" className="!h-7 !px-2 underline" onClick={t.clearAll}>
            נקה סינון
          </Button>
        )}
      </div>
    </div>
  );
}
