import { Download, Undo2, X } from 'lucide-react';
import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, unwrap, type DocKind, type Move } from '@/api/client';
import { useAllItems, useDocIndex, useItem, useLookups } from '@/api/hooks';
import { unitFactor } from '@/features/explain';
import { useInfiniteQuery } from '@tanstack/react-query';
import { BidiText } from '@/components/bidi';
import { ItemPicker } from '@/components/item-picker';
import { Button, EmptyState, ErrorState, Field, FilterChip, IconButton, Input, PageHeader, Skeleton } from '@/components/ui';
import { cx } from '@/lib/cx';
import { downloadCsv } from '@/lib/csv';
import { fmtDate, fmtNum, fmtSigned, fmtTime, num, unitName } from '@/lib/format';
import { DOC_KIND } from '@/lib/labels';
import { signedBase } from '@/lib/stock';

/** The append-only ledger (02 §8). No edit, no delete: the only correction is a reversing document. */
export function MovesPage() {
  const [params, setParams] = useSearchParams();
  const itemId = params.get('item') ?? undefined;
  const kind = (params.get('kind') as DocKind | null) ?? undefined;
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const documentId = params.get('document') ?? undefined;
  const items = useAllItems().data ?? [];
  const look = useLookups();
  const itemFull = useItem(itemId).data;
  const docIndex = useDocIndex();

  const set = (k: string, v?: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  const q = useInfiniteQuery({
    queryKey: ['moves', 'ledger', { itemId, kind, from, to, documentId }],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      (await unwrap(
        api.GET('/api/v1/moves', {
          params: {
            query: {
              item_id: itemId,
              document_kind: kind,
              document_id: documentId,
              occurred_from: from ? new Date(`${from}T00:00:00+02:00`).toISOString() : undefined,
              occurred_to: to ? new Date(`${to}T23:59:59+02:00`).toISOString() : undefined,
              cursor: pageParam,
              limit: 100,
            },
          },
        }),
      )) as { items: Move[]; next_cursor?: string | null },
    getNextPageParam: (l) => l.next_cursor ?? undefined,
  });
  const rows = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);
  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  // With one item selected every row shares a unit, so in/out totals mean something.
  const totals = useMemo(() => {
    if (!itemId || !rows.length || !look.ready) return null;
    let inn = 0;
    let out = 0;
    // Moves keep the unit they were entered in; total in base units, show in the display unit.
    const f = unitFactor(itemFull);
    rows.forEach((m) => {
      const s = signedBase(m, look.internal);
      if (s > 0) inn += s / f;
      if (s < 0) out -= s / f;
    });
    const r = (v: number) => Math.round(v * 100) / 100;
    return { in: r(inn), out: r(out), unit: unitName(itemFull?.display_uom_code ?? 'unit', 2, true) };
  }, [itemId, rows, look, itemFull]);
  // Reversal pairs: a move and the move that reverses it are linked both ways.
  const reversedBy = useMemo(() => {
    const m = new Map<string, Move>();
    rows.forEach((r) => r.reverses_move_id && m.set(r.reverses_move_id, r));
    return m;
  }, [rows]);

  const exportCsv = () =>
    downloadCsv(
      'moves',
      ['תאריך', 'שעה', 'מק״ט', 'מוצר', 'כמות (בסיס)', 'כמות', 'יחידה', 'מ', 'אל', 'סיבה', 'מסמך', 'מבטל תנועה'],
      rows.map((m) => {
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

  const filtered = Boolean(itemId || kind || from || to || documentId);

  return (
    <div className="page">
      <PageHeader
        title="תנועות מלאי"
        meta="ספר התנועות המלא. אין בו עריכה ואין מחיקה: טעות מתוקנת במסמך הפוך, וזוג התנועות מקושר."
        actions={
          <Button variant="quiet" icon={<Download className="size-4" />} onClick={exportCsv} disabled={!rows.length}>
            ייצוא CSV
          </Button>
        }
      />

      {/* Desktop: filters become a sticky rail on the start side, the ledger takes the rest. */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-x-8 xl:grid-cols-[264px_minmax(0,1fr)]">
      <div className="xl:sticky xl:top-20 xl:self-start">
      <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(260px,1.4fr)_1fr_1fr_auto] lg:items-end xl:grid-cols-1 xl:items-stretch">
        <Field label="מוצר" htmlFor="mv-item">
          <div className="flex gap-1">
            <div className="min-w-0 flex-1">
              <ItemPicker value={itemId ?? null} onChange={(it) => set('item', it.id)} />
            </div>
            {itemId && (
              <IconButton label="נקה מוצר" onClick={() => set('item')}>
                <X className="size-4" />
              </IconButton>
            )}
          </div>
        </Field>
        <Field label="מתאריך" htmlFor="mv-from">
          <Input id="mv-from" type="date" value={from} onChange={(e) => set('from', e.target.value)} />
        </Field>
        <Field label="עד תאריך" htmlFor="mv-to">
          <Input id="mv-to" type="date" value={to} onChange={(e) => set('to', e.target.value)} />
        </Field>
        {filtered && (
          <Button variant="quiet" onClick={() => setParams({}, { replace: true })}>
            נקה סינון
          </Button>
        )}
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-2 xl:flex-col xl:items-stretch" role="group" aria-label="סוג מסמך">
        <span className="hidden text-[13px] font-medium text-ink-2 xl:block">סוג מסמך</span>
        <FilterChip active={!kind} onClick={() => set('kind')}>
          כל הסוגים
        </FilterChip>
        {(['receipt', 'shipment', 'adjustment'] as const).map((k) => (
          <FilterChip key={k} active={kind === k} onClick={() => set('kind', k)}>
            {DOC_KIND[k].many}
          </FilterChip>
        ))}
        {documentId && (
          <span className="ms-2 inline-flex items-center gap-1 text-[13px] text-ink-2">
            מסנן לפי מסמך אחד
            <IconButton size="s" label="הסר סינון מסמך" onClick={() => set('document')}>
              <X className="size-4" />
            </IconButton>
          </span>
        )}
      </div>
      {totals && (
        <div className="mb-5 hidden rounded-m border border-line p-4 xl:block">
          <div className="mb-2 text-[13px] font-medium text-ink-2">בתנועות שבתצוגה</div>
          <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-[14px]">
            <dt className="text-ink-2">נכנס</dt>
            <dd className="tnum font-semibold text-bag">
              {fmtNum(totals.in)} {totals.unit}
            </dd>
            <dt className="text-ink-2">יצא</dt>
            <dd className="tnum font-semibold">
              {fmtNum(totals.out)} {totals.unit}
            </dd>
            <dt className="text-ink-2">נטו</dt>
            <dd className="tnum font-semibold" dir="ltr">
              {fmtSigned(totals.in - totals.out)}
            </dd>
          </dl>
        </div>
      )}
      </div>
      <div className="min-w-0">

      {q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.isLoading || !look.ready ? (
        <div className="space-y-1">
          {Array.from({ length: 10 }, (_, i) => (
            <Skeleton key={i} className="h-10" />
          ))}
        </div>
      ) : !rows.length ? (
        <EmptyState text={filtered ? 'אין תנועות שמתאימות לסינון.' : 'עוד אין תנועות. הן נוצרות כשרושמים קבלה, משלוח או התאמה.'} />
      ) : (
        <>
          <div className="@container overflow-x-auto">
            <table className="dt dense min-w-[760px]">
              <thead>
                <tr>
                  <th scope="col">זמן</th>
                  <th scope="col">מוצר</th>
                  <th scope="col" className="num">
                    כמות
                  </th>
                  <th scope="col">מ ← אל</th>
                  <th scope="col">סיבה</th>
                  <th scope="col">מסמך</th>
                  <th scope="col" className="num hidden @min-[1100px]:table-cell">
                    ביחידת בסיס
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => {
                  const it = itemById.get(m.item_id);
                  const s = Math.sign(signedBase(m, look.internal));
                  const reversal = Boolean(m.reverses_move_id);
                  const undone = reversedBy.get(m.id);
                  return (
                    <tr key={m.id} className={cx(undone && 'text-ink-3')}>
                      <td className="tnum whitespace-nowrap text-ink-2">
                        {fmtDate(m.occurred_at)} <span className="text-ink-3">{fmtTime(m.occurred_at)}</span>
                      </td>
                      <td className="max-w-[360px]">
                        {it ? (
                          <Link to={`/items/${it.id}`} className="block truncate hover:text-bag hover:underline">
                            <BidiText text={it.name_he.split(',')[0]!} />
                          </Link>
                        ) : (
                          '…'
                        )}
                      </td>
                      <td
                        className={cx('num font-medium', s > 0 ? 'text-bag' : 'text-ink', undone && '!text-ink-3 line-through')}
                        title={`${fmtNum(m.qty_base)} ${unitName(it?.base_uom_code ?? 'unit', 2, true)} · מקדם ${m.uom_factor_snapshot}`}
                      >
                        <span dir="ltr">{fmtSigned(s * num(m.qty_display))}</span>{' '}
                        <span className="font-normal text-ink-2">{unitName(m.uom_code, num(m.qty_display), true)}</span>
                      </td>
                      <td className="whitespace-nowrap text-ink-2">
                        {routeLabel(m, look, docIndex.get(m.document_id)?.partner_id)}
                      </td>
                      <td className="text-ink-2">
                        {reversal ? (
                          <span className="inline-flex items-center gap-1 text-ink">
                            <Undo2 className="size-3.5" aria-hidden />
                            מבטל תנועה קודמת
                          </span>
                        ) : (
                          (m.reason_code && look.reason.get(m.reason_code)?.name_he) || '—'
                        )}
                      </td>
                      <td>
                        <Link to={`/documents/${m.document_id}`} className="hover:text-bag hover:underline">
                          {DOC_KIND[m.document_kind as DocKind]?.one} <span className="ltr tnum">{m.document_number}</span>
                        </Link>
                        {undone && (
                          <Link to={`/documents/${undone.document_id}`} className="ms-2 text-[12.5px] text-danger hover:underline">
                            בוטל ב-<span className="ltr tnum">{undone.document_number}</span>
                          </Link>
                        )}
                      </td>
                      <td className="num hidden text-ink-2 @min-[1100px]:table-cell" title={`מקדם ${m.uom_factor_snapshot}`}>
                        <span dir="ltr">{fmtSigned(s * num(m.qty_base))}</span> {unitName(it?.base_uom_code ?? 'unit', 2, true)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex items-center gap-3 text-[13px] text-ink-2">
            <span>
              <span className="tnum">{rows.length}</span> תנועות מוצגות
            </span>
            {q.hasNextPage && (
              <Button variant="quiet" size="s" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
                טען עוד 100
              </Button>
            )}
          </div>
        </>
      )}
      </div>
      </div>
    </div>
  );
}

/** "פלסטופק ← מחסן ראשי": the partner's name stands in for the generic supplier/customer location. */
function routeLabel(
  m: Move,
  look: ReturnType<typeof useLookups>,
  partnerId: string | null | undefined,
) {
  const name = (id: string) => {
    const loc = look.location.get(id);
    if (!loc) return '';
    if ((loc.kind === 'supplier' || loc.kind === 'customer') && partnerId) return look.partner.get(partnerId) ?? loc.name;
    return loc.name;
  };
  return `${name(m.location_from_id)} ← ${name(m.location_to_id)}`;
}
