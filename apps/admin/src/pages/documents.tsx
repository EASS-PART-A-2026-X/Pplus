import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  ArrowDownToLine,
  Check,
  Download,
  FileText,
  Plus,
  Printer,
  Trash2,
  Truck,
  Undo2,
  SlidersHorizontal,
  TriangleAlert,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type Doc, type DocKind, type DocStatus, type ItemFull } from '@/api/client';
import {
  qk,
  useAllItems,
  useCustomers,
  useDocument,
  useDocuments,
  useInvalidateStock,
  useItem,
  useLookups,
  useReasons,
  useShape,
  useSuppliers,
} from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { ItemPicker } from '@/components/item-picker';
import { ConfirmDialog } from '@/components/overlay';
import {
  Button,
  Chip,
  EmptyState,
  ErrorState,
  Field,
  FilterChip,
  IconButton,
  Input,
  PageHeader,
  Select,
  Skeleton,
  type Tone,
} from '@/components/ui';
import { DocSummary } from '@/features/doc-summary';
import { Qty } from '@/features/explain';
import { cx } from '@/lib/cx';
import { downloadCsv } from '@/lib/csv';
import { fmtDate, fmtDateTime, fmtNum, fmtQty, fmtSigned, fmtWhen, linesText, movesText, num, toDateInput, unitName } from '@/lib/format';
import { DOC_KIND, DOC_STATUS } from '@/lib/labels';

const STATUS_TONE: Record<DocStatus, Tone> = { draft: 'draft', approved: 'approved', posted: 'posted', cancelled: 'neutral' };

export function StatusChip({ status }: { status: DocStatus }) {
  return (
    <Chip tone={STATUS_TONE[status]} icon={status === 'posted' ? <Check className="size-3.5" aria-hidden /> : undefined}>
      {DOC_STATUS[status]}
    </Chip>
  );
}

/* ═══ Lists ═══════════════════════════════════════════════════════════ */

export const ReceiptsPage = () => <DocumentsList kind="receipt" />;
export const ShipmentsPage = () => <DocumentsList kind="shipment" />;
export const AdjustmentsPage = () => <DocumentsList kind="adjustment" />;

const KIND_ICON: Record<DocKind, ReactNode> = {
  receipt: <ArrowDownToLine className="size-4" />,
  shipment: <Truck className="size-4" />,
  adjustment: <SlidersHorizontal className="size-4" />,
  transfer: <ArrowLeftRight className="size-4" />,
};

const EMPTY_TEXT: Record<DocKind, string> = {
  receipt: 'עדיין אין קבלות. רשום את הראשונה כשמגיעה סחורה מספק.',
  shipment: 'עדיין אין משלוחים. משלוח מוריד מהמלאי כשהסחורה יוצאת ללקוח.',
  adjustment: 'עדיין אין התאמות. התאמה מתקנת יתרה אחרי פחת, נזק או טעות ספירה.',
  transfer: 'עדיין אין העברות. העברה מזיזה סחורה בין מדפים במחסן.',
};

function DocumentsList({ kind }: { kind: DocKind }) {
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') as DocStatus | null) ?? undefined;
  const navigate = useNavigate();
  const meta = DOC_KIND[kind];
  const list = useDocuments({ kind, status });
  const drafts = useDocuments({ kind, status: 'draft' });
  const look = useLookups();
  const reasons = useReasons().data ?? [];
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  const draftCount = drafts.data?.pages.flatMap((p) => p.items).length ?? 0;
  const partnerHead = kind === 'receipt' ? 'ספק' : kind === 'shipment' ? 'לקוח' : 'סיבה';

  const setStatus = (s?: DocStatus) => {
    const next = new URLSearchParams(params);
    if (s) next.set('status', s);
    else next.delete('status');
    setParams(next, { replace: true });
  };

  return (
    <div className="page">
      <PageHeader
        title={meta.many}
        meta={kind === 'adjustment' ? 'תיקוני יתרה עם סיבה. כל התאמה נרשמת בלדג׳ר וניתנת לביטול בתנועה הפוכה.' : undefined}
        actions={
          <>
            <Button
              variant="quiet"
              icon={<Download className="size-4" />}
              disabled={!rows.length}
              onClick={() =>
                downloadCsv(
                  meta.many,
                  ['מספר', 'תאריך', partnerHead, 'אסמכתא', 'שורות', 'מצב'],
                  rows.map((d) => [
                    d.display_number,
                    fmtDate(d.occurred_at),
                    d.partner_id ? look.partner.get(d.partner_id) : '',
                    d.external_ref,
                    d.line_count,
                    DOC_STATUS[d.status],
                  ]),
                )
              }
            >
              ייצוא CSV
            </Button>
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => navigate(`${meta.path}/new`)}>
              {kind === 'receipt' ? 'קבלה חדשה' : kind === 'shipment' ? 'משלוח חדש' : 'התאמה חדשה'}
            </Button>
          </>
        }
      />
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="סינון לפי מצב">
        <FilterChip active={!status} onClick={() => setStatus()}>
          הכול
        </FilterChip>
        <FilterChip active={status === 'draft'} onClick={() => setStatus('draft')} count={draftCount}>
          טיוטות
        </FilterChip>
        <FilterChip active={status === 'posted'} onClick={() => setStatus('posted')}>
          נרשמו
        </FilterChip>
        <FilterChip active={status === 'cancelled'} onClick={() => setStatus('cancelled')}>
          בוטלו
        </FilterChip>
      </div>
      {list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : list.isLoading ? (
        <div className="space-y-1">
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-12" />
          ))}
        </div>
      ) : !rows.length ? (
        <EmptyState
          text={status ? 'אין מסמכים במצב הזה.' : EMPTY_TEXT[kind]}
          action={
            <Button variant="primary" icon={KIND_ICON[kind]} onClick={() => navigate(`${meta.path}/new`)}>
              {kind === 'receipt' ? 'קבלה חדשה' : kind === 'shipment' ? 'משלוח חדש' : 'התאמה חדשה'}
            </Button>
          }
        />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="dt min-w-[760px]">
              <thead>
                <tr>
                  <th scope="col">מספר</th>
                  <th scope="col">תאריך</th>
                  <th scope="col">{partnerHead}</th>
                  <th scope="col">{kind === 'receipt' ? 'תעודת משלוח' : kind === 'shipment' ? 'הזמנת הלקוח' : 'הערות'}</th>
                  <th scope="col" className="num">
                    שורות
                  </th>
                  <th scope="col">מצב</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((d) => (
                  <tr
                    key={d.id}
                    data-href
                    tabIndex={0}
                    onClick={() => navigate(`/documents/${d.id}`)}
                    onKeyDown={(e) => e.key === 'Enter' && navigate(`/documents/${d.id}`)}
                  >
                    <td className="font-medium">
                      {d.display_number ? (
                        <span className="ltr tnum">{d.display_number}</span>
                      ) : (
                        <span className="text-ink-2">טיוטה</span>
                      )}
                    </td>
                    <td className="tnum text-ink-2">{fmtDate(d.occurred_at)}</td>
                    <td>
                      {d.partner_id
                        ? look.partner.get(d.partner_id)
                        : kind === 'adjustment'
                          ? <ReasonOf docId={d.id} reasons={reasons} />
                          : '—'}
                    </td>
                    <td className="text-ink-2">{d.external_ref ? <span className="ltr tnum">{d.external_ref}</span> : '—'}</td>
                    <td className="num">{d.line_count}</td>
                    <td>
                      <StatusChip status={d.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {list.hasNextPage && (
            <Button variant="quiet" className="mt-3" loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>
              טען עוד
            </Button>
          )}
        </>
      )}
    </div>
  );
}

/** The summary row has no reason; read it lazily from the document (cached). */
function ReasonOf({ docId, reasons }: { docId: string; reasons: { code: string; name_he: string }[] }) {
  const doc = useDocument(docId).data;
  if (!doc) return <span className="text-ink-3">…</span>;
  return <>{reasons.find((r) => r.code === doc.reason_code)?.name_he ?? doc.reason_code ?? '—'}</>;
}

/* ═══ One document: shared anatomy for all kinds (02 §7) ═════════════ */

export function DocumentPage() {
  const { id } = useParams();
  const { data, error, refetch, isLoading } = useDocument(id);
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (isLoading || !data)
    return (
      <div className="page space-y-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-24" />
        <Skeleton className="h-64" />
      </div>
    );
  return <DocumentEditor key={`${data.id}:${data.version}`} kind={data.kind} doc={data} />;
}

export function NewDocumentPage({ kind }: { kind: DocKind }) {
  const [params] = useSearchParams();
  const prefill = [...(params.get('items')?.split(',') ?? []), ...(params.get('item') ? [params.get('item')!] : [])].filter(Boolean);
  return <DocumentEditor key={kind} kind={kind} prefillItems={prefill} />;
}

type Line = {
  key: string;
  item_id: string | null;
  qty: string;
  uom_code: string;
  sign: 1 | -1;
  expected: string;
  note: string;
};

/** What a line does to its item's balance; reported up for the desktop summary panel. */
type LineEffect = {
  negative: boolean;
  deltaPct: number | null;
  afterText: string;
  itemId: string | null;
  before: number;
  after: number;
  reorder: number;
  unit: string;
};

let lineSeq = 0;
const newLine = (p: Partial<Line> = {}): Line => ({
  key: `l${++lineSeq}`,
  item_id: null,
  qty: '',
  uom_code: '',
  sign: 1,
  expected: '',
  note: '',
  ...p,
});

function DocumentEditor({ kind, doc, prefillItems = [] }: { kind: DocKind; doc?: Doc; prefillItems?: string[] }) {
  const meta = DOC_KIND[kind];
  const navigate = useNavigate();
  const qc = useQueryClient();
  const invalidateStock = useInvalidateStock();
  const shape = useShape().data;
  const suppliers = useSuppliers().data ?? [];
  const customers = useCustomers().data ?? [];
  const reasons = useReasons().data ?? [];
  const allItems = useAllItems().data ?? [];
  const look = useLookups();
  const editable = !doc || doc.status === 'draft' || doc.status === 'approved';
  const allowNegative = shape?.rules.allow_negative_stock ?? false;
  const needsApproval = shape?.rules.require_approval_before_post ?? false;

  const initial = useMemo(
    () => ({
      partner: doc?.supplier_id ?? doc?.customer_id ?? '',
      external_ref: doc?.external_ref ?? '',
      date: doc ? toDateInput(doc.occurred_at) : toDateInput(new Date()),
      notes: doc?.notes ?? '',
      reason: doc?.reason_code ?? '',
      lines: doc
        ? doc.lines.map((l) =>
            newLine({
              item_id: l.item_id,
              qty: String(Math.abs(num(l.qty))),
              sign: num(l.qty) < 0 ? -1 : 1,
              uom_code: l.uom_code,
              expected: l.expected_qty_base ? '' : '',
              note: l.note ?? '',
            }),
          )
        : [],
    }),
    [doc],
  );
  const [head, setHead] = useState({
    partner: initial.partner,
    external_ref: initial.external_ref,
    date: initial.date,
    notes: initial.notes,
    reason: initial.reason,
  });
  const [lines, setLines] = useState<Line[]>(initial.lines.length ? initial.lines : [newLine({ sign: kind === 'adjustment' ? -1 : 1 })]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<null | 'post' | 'reverse' | 'delete'>(null);
  const [ackDelta, setAckDelta] = useState(false);
  const firstRender = useRef(true);

  // Prefill from ?items= (from Today, an item page, or the explain drawer).
  useEffect(() => {
    if (doc || !prefillItems.length || !allItems.length || !firstRender.current) return;
    firstRender.current = false;
    const picked = prefillItems.map((id) => allItems.find((i) => i.id === id)).filter(Boolean);
    if (picked.length)
      setLines(
        picked.map((it) =>
          newLine({ item_id: it!.id, uom_code: it!.display_uom_code, sign: kind === 'adjustment' ? -1 : 1 }),
        ),
      );
  }, [doc, prefillItems, allItems, kind]);

  // Default partner for a new receipt when there is only one supplier.
  useEffect(() => {
    if (doc || head.partner) return;
    if (kind === 'receipt' && suppliers.length === 1) setHead((h) => ({ ...h, partner: suppliers[0]!.id }));
  }, [doc, head.partner, kind, suppliers]);

  const dirty =
    JSON.stringify(head) !==
      JSON.stringify({
        partner: initial.partner,
        external_ref: initial.external_ref,
        date: initial.date,
        notes: initial.notes,
        reason: initial.reason,
      }) ||
    JSON.stringify(lines.map(({ key: _k, ...l }) => l)) !== JSON.stringify(initial.lines.map(({ key: _k, ...l }) => l));

  // Leaving with unsaved edits asks first.
  useEffect(() => {
    if (!editable || !dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty, editable]);

  const reason = reasons.find((r) => r.code === head.reason);
  const effective = lines.filter((l) => l.item_id);

  /* Line effects are computed in LineRow (it has the item's unit tree); collect them here. */
  const [effects, setEffects] = useState<Record<string, LineEffect>>({});
  const negatives = Object.entries(effects).filter(([k, v]) => v.negative && lines.some((l) => l.key === k));
  const bigDeltas = Object.entries(effects).filter(([k, v]) => v.deltaPct !== null && Math.abs(v.deltaPct) > 20 && lines.some((l) => l.key === k));

  function validate(forPost: boolean) {
    const e: Record<string, string> = {};
    if (kind !== 'adjustment' && !head.partner) e.partner = kind === 'receipt' ? 'בחר ספק' : 'בחר לקוח';
    if (kind === 'adjustment' && !head.reason) e.reason = 'בחר סיבה. כל התאמה נרשמת עם סיבה.';
    if (reason?.requires_note && !head.notes.trim()) e.notes = `הסיבה „${reason.name_he}” דורשת הערה`;
    if (!effective.length) e.lines = 'הוסף לפחות שורה אחת עם מוצר';
    lines.forEach((l) => {
      if (!l.item_id) return;
      if (!(num(l.qty) > 0)) e[`qty:${l.key}`] = 'הזן כמות גדולה מ-0';
      if (!l.uom_code) e[`uom:${l.key}`] = 'בחר יחידה';
    });
    if (forPost && !allowNegative && negatives.length) e.lines = 'יש שורות שיגרמו ליתרה שלילית. תקן את הכמות או רשום קודם קבלה.';
    if (forPost && bigDeltas.length && !ackDelta) e.ack = 'סמן שבדקת את ההפרש מההזמנה';
    setErrors(e);
    if (Object.keys(e).length) {
      const first = Object.values(e)[0];
      toast.error(first);
    }
    return !Object.keys(e).length;
  }

  const body = () => {
    const ls = effective.map((l) => ({
      item_id: l.item_id!,
      qty: String(num(l.qty) * (kind === 'adjustment' ? l.sign : 1)),
      uom_code: l.uom_code,
      note: l.note.trim() || null,
      ...(kind === 'receipt' && l.expected ? { expected_qty: l.expected } : {}),
    }));
    const changedDate = head.date !== initial.date;
    const occurred_at = changedDate
      ? head.date === toDateInput(new Date())
        ? new Date().toISOString()
        : new Date(`${head.date}T12:00:00+02:00`).toISOString()
      : undefined;
    return { ls, occurred_at };
  };

  /** Saves (create or patch) and returns the fresh document. */
  async function save(): Promise<Doc> {
    const { ls, occurred_at } = body();
    const common = {
      external_ref: head.external_ref.trim() || null,
      notes: head.notes.trim() || null,
      ...(occurred_at ? { occurred_at } : {}),
    };
    if (!doc) {
      if (kind === 'receipt')
        return unwrap(api.POST('/api/v1/receipts', { body: { ...common, supplier_id: head.partner, lines: ls } as never })) as Promise<Doc>;
      if (kind === 'shipment')
        return unwrap(api.POST('/api/v1/shipments', { body: { ...common, customer_id: head.partner, lines: ls } as never })) as Promise<Doc>;
      return unwrap(
        api.POST('/api/v1/adjustments', {
          body: { notes: common.notes, ...(occurred_at ? { occurred_at } : {}), reason_code: head.reason, lines: ls } as never,
        }),
      ) as Promise<Doc>;
    }
    if (!dirty) return doc;
    return unwrap(
      api.PATCH('/api/v1/documents/{document_id}', {
        params: { path: { document_id: doc.id } },
        body: {
          version: doc.version,
          ...common,
          ...(kind === 'adjustment' ? { reason_code: head.reason } : { partner_id: head.partner }),
          lines: ls,
        } as never,
      }),
    ) as Promise<Doc>;
  }

  const onError = (e: unknown) => {
    if (e instanceof ApiError) {
      if (e.status === 409 && e.code === 'version.conflict') {
        toast.error('המסמך שונה בינתיים על ידי משתמש אחר. הטיוטה רועננה; בדוק ונסה שוב.');
        if (doc) qc.invalidateQueries({ queryKey: qk.doc(doc.id) });
        return;
      }
      if (e.code === 'stock.negative') {
        const p = e.problem as unknown as { item_id?: string; resulting_on_hand?: string };
        const it = allItems.find((i) => i.id === p.item_id);
        toast.error(
          it
            ? `הרישום נכשל: ${it.name_he.split(',')[0]} יגיע ליתרה שלילית (${fmtNum(p.resulting_on_hand ?? 0)} יח׳ בסיס). היתרה השתנתה בינתיים או שהכמות גדולה מהמלאי.`
            : e.message,
        );
        return;
      }
      if (e.code === 'stock.busy') {
        toast.error('היתרה נעולה כרגע על ידי רישום אחר. נסה שוב בעוד רגע.', { action: { label: 'נסה שוב', onClick: () => post.mutate() } });
        return;
      }
      if (e.problem?.errors?.length) {
        toast.error(e.problem.errors.map((x) => x.message_he).join('. '));
        return;
      }
      toast.error(e.userMessage);
      return;
    }
    toast.error('אין חיבור לשרת. השינויים לא נשמרו; נסה שוב.');
  };

  const saveDraft = useMutation({
    mutationFn: save,
    onSuccess: (d) => {
      qc.setQueryData(qk.doc(d.id), d);
      qc.invalidateQueries({ queryKey: qk.docs });
      toast.success('הטיוטה נשמרה');
      if (!doc) navigate(`/documents/${d.id}`, { replace: true });
    },
    onError,
  });

  const post = useMutation({
    mutationFn: async () => {
      const saved = await save();
      if (!doc) qc.setQueryData(qk.doc(saved.id), saved);
      return unwrap(
        api.POST('/api/v1/documents/{document_id}/post', {
          params: { path: { document_id: saved.id } },
          body: { version: saved.version },
        }),
      ) as Promise<Doc>;
    },
    onSuccess: async (d) => {
      setConfirm(null);
      qc.setQueryData(qk.doc(d.id), d);
      await invalidateStock();
      const moves = d.lines.reduce((s, l) => s + l.moves.length, 0);
      toast.success(`${meta.one} ${d.display_number} ${meta.posted}: ${movesText(moves)} במלאי`);
      if (!doc) navigate(`/documents/${d.id}`, { replace: true });
    },
    onError: (e) => {
      setConfirm(null);
      onError(e);
    },
  });

  const approve = useMutation({
    mutationFn: async () => {
      const saved = await save();
      return unwrap(
        api.POST('/api/v1/documents/{document_id}/approve', {
          params: { path: { document_id: saved.id } },
          body: { version: saved.version },
        }),
      ) as Promise<Doc>;
    },
    onSuccess: (d) => {
      qc.setQueryData(qk.doc(d.id), d);
      qc.invalidateQueries({ queryKey: qk.docs });
      toast.success('המסמך אושר וממתין לרישום');
      if (!doc) navigate(`/documents/${d.id}`, { replace: true });
    },
    onError,
  });

  const reverse = useMutation({
    mutationFn: () =>
      unwrap(api.POST('/api/v1/documents/{document_id}/reverse', { params: { path: { document_id: doc!.id } } })) as Promise<Doc>,
    onSuccess: async (d) => {
      setConfirm(null);
      await invalidateStock();
      toast.success(`נרשמה תנועה הפוכה: ${meta.one} ${d.display_number}`);
      navigate(`/documents/${d.id}`);
    },
    onError: (e) => {
      setConfirm(null);
      onError(e);
    },
  });

  const remove = useMutation({
    mutationFn: () => unwrap(api.DELETE('/api/v1/documents/{document_id}', { params: { path: { document_id: doc!.id } } })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.docs });
      toast.success('הטיוטה נמחקה');
      navigate(meta.path);
    },
    onError,
  });

  const partnerName = head.partner ? look.partner.get(head.partner) : null;
  const busy = saveDraft.isPending || post.isPending || approve.isPending;
  const title = doc?.display_number ? (
    <>
      {meta.one} <span className="ltr tnum">{doc.display_number}</span>
    </>
  ) : doc ? (
    `טיוטת ${meta.one}`
  ) : (
    kind === 'receipt' ? 'קבלת סחורה חדשה' : kind === 'shipment' ? 'משלוח חדש' : 'התאמת מלאי חדשה'
  );

  const lineCount = effective.length;
  const postBody =
    kind === 'receipt'
      ? `ירשום ${lineCount === 1 ? 'תנועת כניסה אחת' : `${lineCount} תנועות כניסה`} מ${partnerName ?? 'הספק'} למחסן ויעדכן יתרות.`
      : kind === 'shipment'
        ? `ירשום ${lineCount === 1 ? 'תנועת יציאה אחת' : `${lineCount} תנועות יציאה`} מהמחסן ל${partnerName ?? 'לקוח'} ויוריד מהמלאי.`
        : `ירשום ${lineCount === 1 ? 'תנועת התאמה אחת' : `${lineCount} תנועות התאמה`} (${reason?.name_he ?? 'סיבה'}) ויעדכן יתרות.`;

  return (
    <div className="page">
      <PageHeader
        back={
          <Link to={meta.path} className="mb-1 inline-block text-[13px] text-ink-2 hover:text-ink">
            {meta.many}
          </Link>
        }
        title={
          <span className="flex flex-wrap items-center gap-3">
            {title}
            {doc && <StatusChip status={doc.status} />}
            {doc?.source === 'reversal' && <Chip tone="neutral">תנועה הפוכה</Chip>}
          </span>
        }
        meta={
          doc ? (
            <span className="flex flex-wrap gap-x-4 gap-y-1">
              <span>
                נוצר <span className="tnum">{fmtDateTime(doc.created_at)}</span>
              </span>
              {doc.posted_at && (
                <span>
                  נרשם <span className="tnum">{fmtDateTime(doc.posted_at)}</span>
                </span>
              )}
              {doc.ref_document_id && (
                <Link to={`/documents/${doc.ref_document_id}`} className="text-bag hover:underline">
                  מבטל את המסמך המקורי
                </Link>
              )}
              {doc.reversed_by_document_id && (
                <Link to={`/documents/${doc.reversed_by_document_id}`} className="font-medium text-danger hover:underline">
                  בוטל בתנועה הפוכה
                </Link>
              )}
            </span>
          ) : kind === 'receipt' ? (
            'סחורה שהגיעה מספק. אפשר לשמור כטיוטה ולרשום אחרי הספירה.'
          ) : kind === 'shipment' ? (
            'סחורה שיוצאת ללקוח. הרישום מוריד מהמלאי.'
          ) : (
            'תיקון יתרה עם סיבה. אחרי הרישום אפשר לתקן רק בתנועה הפוכה.'
          )
        }
      />

      {/* Desktop: the document on the start side, a live summary of what posting will do on the end side. */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-8 xl:grid-cols-[minmax(0,1fr)_320px] 2xl:grid-cols-[minmax(0,1fr)_360px]">
      <div className="min-w-0">
      {/* Header fields */}
      <section className="mb-8 grid gap-4 rounded-m border border-line p-5 sm:grid-cols-2 lg:grid-cols-4" aria-label="פרטי המסמך">
        {kind !== 'adjustment' ? (
          <Field label={kind === 'receipt' ? 'ספק' : 'לקוח'} htmlFor="d-partner" required={editable} error={errors.partner}>
            {editable ? (
              <Select
                id="d-partner"
                value={head.partner}
                invalid={!!errors.partner}
                onChange={(e) => setHead((h) => ({ ...h, partner: e.target.value }))}
              >
                <option value="">{kind === 'receipt' ? 'בחר ספק' : 'בחר לקוח'}</option>
                {(kind === 'receipt' ? suppliers : customers)
                  .filter((p) => p.is_active || p.id === head.partner)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </Select>
            ) : (
              <ReadValue>
                <Link
                  to={`/${kind === 'receipt' ? 'suppliers' : 'customers'}/${head.partner}`}
                  className="hover:text-bag hover:underline"
                >
                  {partnerName ?? '—'}
                </Link>
              </ReadValue>
            )}
          </Field>
        ) : (
          <Field label="סיבה" htmlFor="d-reason" required={editable} error={errors.reason}>
            {editable ? (
              <Select
                id="d-reason"
                value={head.reason}
                invalid={!!errors.reason}
                onChange={(e) => setHead((h) => ({ ...h, reason: e.target.value }))}
              >
                <option value="">בחר סיבה</option>
                {reasons
                  .filter((r) => r.is_active || r.code === head.reason)
                  .map((r) => (
                    <option key={r.code} value={r.code}>
                      {r.name_he}
                    </option>
                  ))}
              </Select>
            ) : (
              <ReadValue>{reason?.name_he ?? head.reason}</ReadValue>
            )}
          </Field>
        )}
        {kind !== 'adjustment' && (
          <Field
            label={kind === 'receipt' ? 'מס׳ תעודת משלוח של הספק' : 'מס׳ הזמנת הלקוח'}
            htmlFor="d-ref"
            hint={kind === 'receipt' && editable ? 'מונע רישום כפול של אותה תעודה' : undefined}
          >
            {editable ? (
              <Input
                id="d-ref"
                dir="ltr"
                className="tnum text-end"
                value={head.external_ref}
                onChange={(e) => setHead((h) => ({ ...h, external_ref: e.target.value }))}
              />
            ) : (
              <ReadValue>{head.external_ref ? <span className="ltr tnum">{head.external_ref}</span> : '—'}</ReadValue>
            )}
          </Field>
        )}
        <Field label="תאריך" htmlFor="d-date">
          {editable ? (
            <Input
              id="d-date"
              type="date"
              max={toDateInput(new Date())}
              value={head.date}
              onChange={(e) => setHead((h) => ({ ...h, date: e.target.value }))}
              className="tnum"
            />
          ) : (
            <ReadValue>
              <span className="tnum">{doc ? fmtDate(doc.occurred_at) : ''}</span>
            </ReadValue>
          )}
        </Field>
        <Field
          label="הערות"
          htmlFor="d-notes"
          error={errors.notes}
          className={kind === 'adjustment' ? 'sm:col-span-2 lg:col-span-2' : undefined}
        >
          {editable ? (
            <Input
              id="d-notes"
              value={head.notes}
              invalid={!!errors.notes}
              onChange={(e) => setHead((h) => ({ ...h, notes: e.target.value }))}
              placeholder={reason?.requires_note ? 'חובה עבור הסיבה הזו' : undefined}
            />
          ) : (
            <ReadValue>{head.notes || '—'}</ReadValue>
          )}
        </Field>
      </section>

      {/* Lines */}
      <section aria-labelledby="lines-h">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 id="lines-h" className="text-title-s font-semibold">
            שורות
          </h2>
          {editable && (
            <span className="text-[13px] text-ink-2">
              {kind === 'adjustment' ? 'לכל שורה: הוספה או הפחתה, והיתרה שתתקבל.' : 'העמודה „אחרי” מראה את היתרה שתתקבל ברישום.'}
            </span>
          )}
        </div>
        {errors.lines && (
          <p role="alert" className="mb-3 flex items-center gap-2 rounded-s bg-danger-tint px-3 py-2 text-[14px] text-danger">
            <TriangleAlert className="size-4 shrink-0" />
            {errors.lines}
          </p>
        )}
        <div className="overflow-x-auto rounded-m border border-line max-md:overflow-visible">
          <table className="dt dt-stack min-w-[880px]">
            <thead>
              <tr>
                <th scope="col" className="w-10 text-center">
                  #
                </th>
                <th scope="col" className="min-w-[280px]">
                  מוצר
                </th>
                {kind === 'adjustment' && <th scope="col">כיוון</th>}
                <th scope="col" className="num w-32">
                  כמות
                </th>
                <th scope="col" className="w-36">
                  יחידה
                </th>
                {kind === 'receipt' && editable && (
                  <th scope="col" className="num w-28" title="הכמות בתעודה או בהזמנה, להשוואה">
                    צפוי
                  </th>
                )}
                <th scope="col" className="num">
                  {editable ? 'במלאי כעת' : 'ביחידת בסיס'}
                </th>
                {editable && (
                  <th scope="col" className="num">
                    אחרי
                  </th>
                )}
                {editable && <th scope="col" className="w-12" aria-label="פעולות" />}
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <LineRow
                  key={l.key}
                  n={i + 1}
                  kind={kind}
                  line={l}
                  posted={doc && !editable ? doc.lines[i] : undefined}
                  editable={editable}
                  errors={errors}
                  exclude={lines.map((x) => x.item_id ?? '')}
                  autoFocus={!doc && i === lines.length - 1 && i > 0}
                  onChange={(p) => setLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, ...p } : x)))}
                  onRemove={
                    lines.length > 1 || l.item_id
                      ? () => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : [newLine({ sign: l.sign })]))
                      : undefined
                  }
                  onEffect={(eff) =>
                    setEffects((m) =>
                      JSON.stringify(m[l.key]) === JSON.stringify(eff) ? m : { ...m, [l.key]: eff },
                    )
                  }
                />
              ))}
            </tbody>
          </table>
        </div>
        {editable && (
          <Button
            variant="quiet"
            size="s"
            className="mt-2"
            icon={<Plus className="size-4" />}
            onClick={() => setLines((ls) => [...ls, newLine({ sign: kind === 'adjustment' ? -1 : 1 })])}
          >
            הוסף שורה
          </Button>
        )}
        {editable && bigDeltas.length > 0 && (
          <label className="mt-4 flex items-start gap-3 rounded-s border border-signal/40 bg-signal-tint px-4 py-3 text-[14px]">
            <input
              type="checkbox"
              checked={ackDelta}
              onChange={(e) => setAckDelta(e.target.checked)}
              className="mt-0.5 size-4 accent-[var(--color-bag)]"
            />
            <span>
              <span className="font-medium text-signal">
                {bigDeltas.length === 1 ? 'בשורה אחת' : `ב-${bigDeltas.length} שורות`} הכמות שונה מהצפוי ביותר מ-20%.
              </span>{' '}
              אישרתי שהכמות שונה מההזמנה.
              {errors.ack && <span className="block text-danger">{errors.ack}</span>}
            </span>
          </label>
        )}
      </section>
      </div>
      <DocSummary
        kind={kind}
        doc={doc}
        editable={editable}
        partnerId={head.partner}
        reason={reason?.name_he ?? null}
        lines={lines}
        effects={effects}
        allItems={allItems}
        checks={[
          [kind === 'adjustment' ? 'נבחרה סיבה' : kind === 'receipt' ? 'נבחר ספק' : 'נבחר לקוח', kind === 'adjustment' ? !!head.reason : !!head.partner],
          ['לכל שורה מוצר וכמות', effective.length > 0 && effective.every((l) => num(l.qty) > 0)],
          ['אין יתרה שלילית', allowNegative || negatives.length === 0],
          ...(bigDeltas.length ? ([['ההפרש מהצפוי אושר', ackDelta]] as [string, boolean][]) : []),
        ]}
      />
      </div>

      {/* Sticky footer: actions (02 §7) */}
      <div className="no-print sticky bottom-[68px] z-20 -mx-4 mt-8 border-t border-line bg-paper/95 backdrop-blur sm:-mx-6 md:bottom-0 md:-mx-8 lg:-mx-10">
        <div className="flex flex-wrap items-center gap-2 px-4 py-3 sm:px-6 md:px-8 lg:px-10">
          {editable ? (
            <>
              {doc && (
                <Button variant="quiet" icon={<Trash2 className="size-4" />} onClick={() => setConfirm('delete')}>
                  מחק טיוטה
                </Button>
              )}
              <span className="ms-auto hidden text-[13px] text-ink-2 sm:inline" aria-live="polite">
                {negatives.length && !allowNegative
                  ? 'לא ניתן לרשום: יש יתרה שלילית'
                  : dirty
                    ? 'יש שינויים שלא נשמרו'
                    : doc
                      ? `נשמר ${fmtWhen(doc.updated_at)}`
                      : ''}
              </span>
              <Button
                className="ms-auto sm:ms-0"
                onClick={() => validate(false) && saveDraft.mutate()}
                loading={saveDraft.isPending}
                disabled={busy || (!!doc && !dirty)}
              >
                שמור טיוטה
              </Button>
              {needsApproval && doc?.status !== 'approved' ? (
                <Button variant="primary" onClick={() => validate(true) && approve.mutate()} loading={approve.isPending} disabled={busy}>
                  אשר לרישום
                </Button>
              ) : (
                <Button
                  variant="primary"
                  onClick={() => validate(true) && setConfirm('post')}
                  disabled={busy || (!allowNegative && negatives.length > 0)}
                  title={!allowNegative && negatives.length ? 'יש שורות שיגרמו ליתרה שלילית' : undefined}
                >
                  {meta.post}
                </Button>
              )}
            </>
          ) : (
            <>
              {doc?.status === 'posted' && !doc.reversed_by_document_id && (
                <Button variant="danger" icon={<Undo2 className="size-4" />} onClick={() => setConfirm('reverse')}>
                  תנועה הפוכה
                </Button>
              )}
              <Link
                to={`/moves?document=${doc?.id}`}
                className="inline-flex h-10 items-center gap-2 rounded-s px-3 text-[14px] text-ink-2 hover:bg-mist hover:text-ink"
              >
                <FileText className="size-4" />
                התנועות בלדג׳ר
              </Link>
              <Button className="ms-auto" icon={<Printer className="size-4" />} onClick={() => window.print()}>
                הדפס
              </Button>
            </>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirm === 'post'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`${meta.post}?`}
        body={
          <>
            <p>{postBody}</p>
            <ul className="my-3 divide-y divide-line rounded-s border border-line">
              {effective.map((l) => {
                const it = allItems.find((x) => x.id === l.item_id);
                return (
                  <li key={l.key} className="flex justify-between gap-4 px-3 py-2 text-[14px] text-ink">
                    <span className="truncate">{it ? <BidiText text={it.name_he.split(',')[0]!} /> : ''}</span>
                    <span className="tnum font-medium whitespace-nowrap">
                      <span dir="ltr">
                        {kind === 'shipment' ? '−' : kind === 'adjustment' && l.sign < 0 ? '−' : '+'}
                        {fmtNum(l.qty)}
                      </span>{' '}
                      {unitName(l.uom_code, num(l.qty), true)}
                    </span>
                  </li>
                );
              })}
            </ul>
            <p>לא ניתן לערוך לאחר מכן, רק לתקן בתנועה הפוכה.</p>
          </>
        }
        confirm={`${meta.post}: ${linesText(lineCount)}`}
        onConfirm={() => post.mutate()}
        loading={post.isPending}
      />
      <ConfirmDialog
        open={confirm === 'reverse'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="לבטל בתנועה הפוכה?"
        body={
          <p>
            תיווצר ותירשם {meta.one} חדשה שמבטלת את {doc?.display_number}:{' '}
            {kind === 'receipt' ? 'הכמויות יירדו מהמלאי' : kind === 'shipment' ? 'הכמויות יחזרו למלאי' : 'ההתאמה תתהפך'}. המסמך
            המקורי נשאר בספר התנועות, מקושר לביטול.
          </p>
        }
        confirm="צור תנועה הפוכה"
        tone="danger"
        onConfirm={() => reverse.mutate()}
        loading={reverse.isPending}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="למחוק את הטיוטה?"
        body={<p>הטיוטה תימחק. היא לא נרשמה, כך שהמלאי לא משתנה.</p>}
        confirm="מחק טיוטה"
        tone="danger"
        onConfirm={() => remove.mutate()}
        loading={remove.isPending}
      />
    </div>
  );
}

function ReadValue({ children }: { children: ReactNode }) {
  return <div className="flex h-10 items-center text-[15px] text-ink">{children}</div>;
}

/* ── One line: item, quantity, unit, and what the balance becomes ───── */

function LineRow({
  n,
  kind,
  line,
  posted,
  editable,
  errors,
  exclude,
  autoFocus,
  onChange,
  onRemove,
  onEffect,
}: {
  n: number;
  kind: DocKind;
  line: Line;
  posted?: Doc['lines'][number];
  editable: boolean;
  errors: Record<string, string>;
  exclude: string[];
  autoFocus?: boolean;
  onChange: (p: Partial<Line>) => void;
  onRemove?: () => void;
  onEffect: (e: LineEffect) => void;
}) {
  const { data: item } = useItem(line.item_id ?? undefined);
  const units = item?.units ?? [];
  const factor = num(units.find((u) => u.uom_code === line.uom_code)?.factor_to_base ?? 0);
  const dispFactor = num(units.find((u) => u.uom_code === item?.display_uom_code)?.factor_to_base ?? 1) || 1;
  const sign = kind === 'shipment' ? -1 : kind === 'adjustment' ? line.sign : 1;
  const deltaBase = num(line.qty) * factor * sign;
  const afterBase = item ? num(item.stat.on_hand) + deltaBase : 0;
  const afterDisp = afterBase / dispFactor;
  const negative = !!item && afterBase < 0;
  const deltaPct = kind === 'receipt' && line.expected && num(line.expected) > 0 ? ((num(line.qty) - num(line.expected)) / num(line.expected)) * 100 : null;
  const afterRounded = Math.round(afterDisp * 100) / 100;
  const afterText = item ? fmtQty(afterRounded, item.display_uom_code, true) : '';
  const afterNode = item ? (
    <>
      <span dir="ltr">{fmtNum(afterRounded)}</span> {unitName(item.display_uom_code, afterRounded, true)}
    </>
  ) : null;

  useEffect(() => {
    onEffect({
      negative,
      deltaPct,
      afterText,
      itemId: item?.id ?? null,
      before: item ? num(item.stat.on_hand) / dispFactor : 0,
      after: afterRounded,
      reorder: item ? num(item.reorder_point) / dispFactor : 0,
      unit: item?.display_uom_code ?? '',
    });
  }, [negative, deltaPct, afterText, onEffect, item, afterRounded, dispFactor]);

  // A unit that the item does not have falls back to its display unit.
  useEffect(() => {
    if (item && editable && !units.some((u) => u.uom_code === line.uom_code)) onChange({ uom_code: item.display_uom_code });
  }, [item, editable, units, line.uom_code, onChange]);

  if (!editable && posted) {
    return (
      <tr>
        <td data-n className="text-center text-ink-3">{n}</td>
        <td data-span="2">
          {item ? (
            <Link to={`/items/${item.id}`} className="font-medium hover:text-bag">
              <BidiText text={item.name_he} />
            </Link>
          ) : (
            <Skeleton className="h-4 w-48" />
          )}
          {posted.note && <div className="text-[12.5px] text-ink-2">{posted.note}</div>}
        </td>
        {kind === 'adjustment' && <td data-label="כיוון">{num(posted.qty) < 0 ? 'הפחתה' : 'הוספה'}</td>}
        <td data-label="כמות" className="num font-medium">
          <span dir="ltr">{fmtNum(Math.abs(num(posted.qty)))}</span>
        </td>
        <td data-label="יחידה">{unitName(posted.uom_code, num(posted.qty))}</td>
        <td data-label="ביחידת בסיס" className="num text-ink-2" title={posted.uom_factor_snapshot ? `מקדם ביום הרישום: ${posted.uom_factor_snapshot}` : undefined}>
          {posted.qty_base ? fmtQty(Math.abs(num(posted.qty_base)), item?.base_uom_code ?? 'unit', true) : '—'}
        </td>
      </tr>
    );
  }

  return (
    <tr className={cx(negative && 'bg-danger-tint/40')}>
      <td data-n className="text-center text-ink-3">{n}</td>
      <td data-span="2" className="py-2">
        <ItemPicker
          value={line.item_id}
          autoFocus={autoFocus}
          exclude={exclude}
          onChange={(it) => onChange({ item_id: it.id, uom_code: it.display_uom_code })}
        />
        {negative && (
          <p className="mt-1 text-[12.5px] text-danger" role="alert">
            יגרום ליתרה שלילית ({afterNode}). מותר רק אם הכלל „מלאי שלילי” דלוק.
          </p>
        )}
        {deltaPct !== null && Math.abs(deltaPct) > 0 && (
          <p className={cx('mt-1 text-[12.5px]', Math.abs(deltaPct) > 20 ? 'text-signal' : 'text-ink-2')}>
            הפרש מהצפוי:{' '}
            <span dir="ltr" className="tnum">
              {fmtSigned(num(line.qty) - num(line.expected))} ({fmtSigned(Math.round(deltaPct))}%)
            </span>
          </p>
        )}
      </td>
      {kind === 'adjustment' && (
        <td data-span="2" data-label="כיוון">
          <div role="radiogroup" aria-label="כיוון" className="inline-flex rounded-s border border-control p-0.5">
            {(
              [
                [-1, 'הפחתה'],
                [1, 'הוספה'],
              ] as const
            ).map(([s, label]) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={line.sign === s}
                onClick={() => onChange({ sign: s })}
                className={cx(
                  'h-8 rounded-[3px] px-2.5 text-[13px] font-medium',
                  line.sign === s ? (s < 0 ? 'bg-ink text-white' : 'bg-bag text-white') : 'text-ink-2',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </td>
      )}
      <td data-label="כמות">
        <Input
          numeric
          aria-label={`כמות בשורה ${n}`}
          value={line.qty}
          invalid={!!errors[`qty:${line.key}`]}
          onChange={(e) => onChange({ qty: e.target.value.replace(/[^\d.]/g, '') })}
          disabled={!line.item_id}
        />
      </td>
      <td data-label="יחידה">
        <UnitSelect item={item} value={line.uom_code} onChange={(v) => onChange({ uom_code: v })} disabled={!item} n={n} />
      </td>
      {kind === 'receipt' && (
        <td data-label="צפוי">
          <Input
            numeric
            aria-label={`כמות צפויה בשורה ${n}`}
            value={line.expected}
            onChange={(e) => onChange({ expected: e.target.value.replace(/[^\d.]/g, '') })}
            disabled={!line.item_id}
            placeholder="—"
          />
        </td>
      )}
      <td data-label="במלאי כעת" className="num">{item ? <Qty item={item} figure="on_hand" /> : <span className="text-ink-3">—</span>}</td>
      <td data-label="אחרי" className={cx('num font-medium', negative ? 'text-danger' : deltaBase > 0 ? 'text-bag' : 'text-ink')}>
        {item && num(line.qty) > 0 ? afterNode : <span className="font-normal text-ink-3">—</span>}
      </td>
      <td data-remove>
        {onRemove && (
          <IconButton label={`הסר שורה ${n}`} size="s" onClick={onRemove}>
            <Trash2 className="size-4" />
          </IconButton>
        )}
      </td>
    </tr>
  );
}

function UnitSelect({
  item,
  value,
  onChange,
  disabled,
  n,
}: {
  item?: ItemFull;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  n: number;
}) {
  const units = [...(item?.units ?? [])].sort((a, b) => num(b.factor_to_base) - num(a.factor_to_base));
  return (
    <Select aria-label={`יחידה בשורה ${n}`} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
      {!units.length && <option value="">—</option>}
      {units.map((u) => (
        <option key={u.uom_code} value={u.uom_code}>
          {unitName(u.uom_code, 2)}
        </option>
      ))}
    </Select>
  );
}

