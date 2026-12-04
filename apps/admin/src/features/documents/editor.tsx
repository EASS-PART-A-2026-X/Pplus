import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import { Ban, CircleCheck, Copy, FileText, ListPlus, Plus, Printer, Trash2, TriangleAlert, Undo2 } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type Doc, type DocKind, type Item, type ItemFull } from '@/api/client';
import { qk, useAllItems, useCustomers, useMe, useInvalidateStock, useLocations, useLookups, useReasons, useShape, useSuppliers, useVehicles } from '@/api/hooks';
import { AutosaveStatusText, UnsavedChangesDialog } from '@/components/form-status';
import { ConfirmDialog } from '@/components/overlay';
import { Button, ErrorState, Field, Input, PageHeader, Select, Skeleton, type OverflowItem } from '@/components/ui';
import { DocSummary } from '@/features/doc-summary';
import { shortName } from '@/features/explain';
import { EntityNotFound } from '@/pages/not-found';
import { cx } from '@/lib/cx';
import { useFocusMode } from '@/lib/focus-mode';
import { useAutosave, useHotkeys, useUnsavedGuard } from '@/lib/forms';
import { fmtDate, fmtDateTime, linesText, movesText, num, toDateInput, unitName } from '@/lib/format';
import { DOC_KIND } from '@/lib/labels';
import { useMedia } from '@/lib/use-media';
import { LastDocCard, PostImpact, PrintSheet, ScanButton, ScanDialog, scanFeedback } from './extras';
import { summarize } from '@/features/shipping/truck-summary';
import { kgText, toSpec } from '@/features/shipping/fleet-parts';
// The warehouse world pulls in three.js: it is a chunk of its own, fetched when a shipment shows it.
const ShipmentWorld = lazy(() => import('./shipment-world').then((m) => ({ default: m.ShipmentWorld })));
import { HandledError, type ShipmentDraftApi } from './use-shipment-draft';
import { addPlannerLine, LineRow, newLine, removePlannerLine, replacePlannerLines, type PlannerLineInput, pickerId, PostedRow, qtyId, type Line, type LineEffect, type TruckOption } from './lines';
import { divQty, incQty, isPositiveQty, ScanDetector } from './logic';
import { itemByBarcode, SaveChip, StatusChip, useDocDetail } from './shared';
import { unmatchedText, type ScanOutcome } from './receipt-scan';
import { ReceiptScanCard } from './receipt-scan-card';
import { DateNotToday, DuplicateRefNote, LinesTotal, ReadinessStrip } from './editor-hints';
import './documents.css';

/* ═══ Routes ══════════════════════════════════════════════════════════ */

export function DocumentPage() {
  const { id } = useParams();
  const q = useDocDetail(id);
  const seed = useSeedFromDoc(q.data);
  if (q.error) {
    if (q.error instanceof ApiError && q.error.status === 404) return <EntityNotFound entity="document" />;
    return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  }
  if (!q.data || !seed) return <EditorSkeleton />;
  // Keyed by id only: autosave bumps the version and must not remount the editor.
  return <DocumentEditor key={q.data.id} kind={q.data.kind} doc={q.data} seed={seed} />;
}

/**
 * `/receipts/new`, `/shipments/new`, `/adjustments/new`. Prefill:
 *   ?item=<id> (repeatable) or ?items=<id>,<id>  — lines with these items (Today, item page, ITM-4 bulk);
 *   ?copy=<documentId>                           — the partner and lines of another document ("שכפל כטיוטה").
 */
export function NewDocumentPage({ kind }: { kind: DocKind }) {
  const [params] = useSearchParams();
  const location = useLocation();
  // Both forms, on every kind: `?item=a&item=b` and `?items=a,b` (and a mix) — in URL order, each item once.
  const ids = [
    ...new Set(
      [...params]
        .filter(([k]) => k === 'item' || k === 'items')
        .flatMap(([, v]) => v.split(','))
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  const copyId = params.get('copy') ?? undefined;
  const allItems = useAllItems();
  const copy = useDocDetail(copyId);
  const waiting = (ids.length > 0 && !allItems.data) || (Boolean(copyId) && !copy.data && !copy.error);
  const seed = useMemo<Seed | null>(() => {
    if (waiting) return null;
    const sign: 1 | -1 = kind === 'adjustment' ? -1 : 1;
    if (copy.data) {
      const d = copy.data;
      const active = new Set((allItems.data ?? []).filter((i) => i.is_active).map((i) => i.id));
      const lines = d.lines
        .filter((l) => !allItems.data || active.has(l.item_id))
        .map((l) => newLine({ item_id: l.item_id, qty: l.qty.replace(/^-/, ''), uom_code: l.uom_code, sign: l.qty.startsWith('-') ? -1 : 1, vehicle_id: l.vehicle_id ?? null }));
      return {
        head: { ...emptyHead(), ...routeOf(d), partner: d.supplier_id ?? d.customer_id ?? '', reason: d.reason_code ?? '' },
        lines: lines.length ? lines : [newLine({ sign })],
        focusFirst: false,
      };
    }
    const picked = ids.map((id) => allItems.data?.find((i) => i.id === id)).filter((i): i is Item => Boolean(i));
    // ?partner=<id>: the supplier or customer page's "קבלה מהספק" / "משלוח ללקוח".
    const partner = kind === 'receipt' || kind === 'shipment' ? (params.get('partner') ?? '') : '';
    return {
      head: { ...emptyHead(), partner },
      lines: picked.length ? picked.map((it) => newLine({ item_id: it.id, uom_code: it.display_uom_code, sign })) : [newLine({ sign })],
      focusFirst: !picked.length,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, kind, location.search]);
  if (!seed) return <EditorSkeleton />;
  return <DocumentEditor key={`${kind}${location.search}`} kind={kind} seed={seed} />;
}

function EditorSkeleton() {
  return (
    <div className="page space-y-4">
      <Skeleton className="h-10 w-72" />
      <Skeleton className="h-24" />
      <Skeleton className="h-64" />
    </div>
  );
}

/* ═══ State ═══════════════════════════════════════════════════════════ */

/** `from` / `to`: a transfer's source and destination locations (applied to every line). */
type Head = { partner: string; external_ref: string; date: string; notes: string; reason: string; from: string; to: string };
type Seed = { head: Head; lines: Line[]; focusFirst: boolean };

const emptyHead = (): Head => ({ partner: '', external_ref: '', date: toDateInput(new Date()), notes: '', reason: '', from: '', to: '' });

/** A transfer's route, read off its first line (the editor keeps one route per document). */
function routeOf(doc: Doc): { from: string; to: string } {
  const l = doc.lines[0];
  return { from: l?.location_from_id ?? '', to: l?.location_to_id ?? '' };
}

const hasPartnerKind = (kind: DocKind) => kind === 'receipt' || kind === 'shipment';

/** What autosave compares and sends: only complete lines, and the date only when it was changed. */
type Payload = {
  partner: string;
  reason: string;
  from: string;
  to: string;
  external_ref: string;
  notes: string;
  date: string | null;
  lines: { item_id: string; qty: string; uom_code: string; note: string | null; expected: string | null; vehicle_id: string | null; from: string | null; to: string | null }[];
};

const EMPTY_PAYLOAD: Payload = { partner: '\u0000', reason: '', from: '', to: '', external_ref: '', notes: '', date: null, lines: [] };

function payloadOf(kind: DocKind, head: Head, lines: Line[], baseDate: string): Payload {
  return {
    partner: hasPartnerKind(kind) ? head.partner : '',
    reason: kind === 'adjustment' ? head.reason : '',
    from: kind === 'transfer' ? head.from : '',
    to: kind === 'transfer' ? head.to : '',
    external_ref: hasPartnerKind(kind) ? head.external_ref.trim() : '',
    notes: head.notes.trim(),
    date: head.date !== baseDate ? head.date : null,
    lines: lines
      .filter((l) => l.item_id && l.uom_code && isPositiveQty(l.qty))
      .map((l) => {
        const q = incQty(l.qty, '0');
        return {
          item_id: l.item_id!,
          qty: kind === 'adjustment' && l.sign < 0 ? `-${q}` : q,
          uom_code: l.uom_code,
          note: l.note.trim() || null,
          expected: kind === 'receipt' && isPositiveQty(l.expected) ? incQty(l.expected, '0') : null,
          vehicle_id: kind === 'shipment' ? l.vehicle_id : null,
          from: kind === 'transfer' ? l.from || head.from : null,
          to: kind === 'transfer' ? l.to || head.to : null,
        };
      }),
  };
}

function headFromDoc(doc: Doc): Head {
  return {
    partner: doc.supplier_id ?? doc.customer_id ?? '',
    external_ref: doc.external_ref ?? '',
    date: toDateInput(doc.occurred_at),
    notes: doc.notes ?? '',
    reason: doc.reason_code ?? '',
    ...routeOf(doc),
  };
}

function linesFromDoc(doc: Doc, units: (itemId: string) => ItemFull['units'] | undefined): Line[] {
  return doc.lines.map((l) => {
    const factor = units(l.item_id)?.find((u) => u.uom_code === l.uom_code)?.factor_to_base;
    return newLine({
      item_id: l.item_id,
      qty: l.qty.replace(/^-/, ''),
      sign: l.qty.startsWith('-') ? -1 : 1,
      uom_code: l.uom_code,
      expected: l.expected_qty_base && factor ? divQty(l.expected_qty_base, String(factor)) : '',
      note: l.note ?? '',
      vehicle_id: l.vehicle_id ?? null,
      from: l.location_from_id ?? '',
      to: l.location_to_id ?? '',
    });
  });
}

/**
 * A draft whose lines carry an expected quantity needs those items' unit trees first: the API keeps
 * the expected quantity in base units and the form shows it in the line's unit.
 */
function useSeedFromDoc(doc: Doc | undefined): Seed | null {
  const need = useMemo(
    () => [...new Set((doc?.lines ?? []).filter((l) => l.expected_qty_base).map((l) => l.item_id))],
    [doc?.id], // only the first copy decides; later versions are the editor's own saves
  );
  const editable = doc && (doc.status === 'draft' || doc.status === 'approved');
  const items = useQueries({
    queries: (editable ? need : []).map((id) => ({
      queryKey: qk.item(id),
      queryFn: () => unwrap(api.GET('/api/v1/items/{item_id}', { params: { path: { item_id: id } } })) as Promise<ItemFull>,
    })),
  });
  const ready = items.every((q) => q.data || q.error);
  const [seed, setSeed] = useState<Seed | null>(null);
  useEffect(() => {
    if (!doc || seed || !ready) return;
    const byId = new Map(items.map((q) => [q.data?.id, q.data] as const));
    const lines = linesFromDoc(doc, (id) => byId.get(id)?.units);
    setSeed({ head: headFromDoc(doc), lines: lines.length ? lines : [newLine({ sign: doc.kind === 'adjustment' ? -1 : 1 })], focusFirst: false });
  }, [doc, seed, ready, items]);
  return seed;
}

/** Thrown after a failure the user was already told about. */
const HANDLED = new Error('handled');

/* ═══ The editor: one anatomy for all kinds (02 §7) ═══════════════════ */

function DocumentEditor({ kind, doc: initialDoc, seed }: { kind: DocKind; doc?: Doc; seed: Seed }) {
  const meta = DOC_KIND[kind];
  const navigate = useNavigate();
  const qc = useQueryClient();
  const invalidateStock = useInvalidateStock();
  const shape = useShape().data;
  const suppliers = useSuppliers().data ?? [];
  const customers = useCustomers().data ?? [];
  const reasons = useReasons().data ?? [];
  const allItems = useAllItems().data ?? [];
  const itemMap = useMemo(() => new Map(allItems.map((i) => [i.id, i] as const)), [allItems]);
  const look = useLookups();
  const phone = useMedia('(max-width: 767px)');

  // The document as saved: starts as the route's copy, then follows the cache (autosave, post, approve).
  const [docId, setDocId] = useState(initialDoc?.id);
  const live = useDocDetail(docId, Boolean(docId)).data;
  const cur = live ?? initialDoc;
  const docIdRef = useRef(initialDoc?.id);
  const versionRef = useRef(initialDoc?.version ?? 0);
  const editable = !cur || cur.status === 'draft' || cur.status === 'approved';
  const allowNegative = shape?.rules.allow_negative_stock ?? false;
  const needsApproval = shape?.rules.require_approval_before_post ?? false;

  const [head, setHead] = useState<Head>(seed.head);
  const [lines, setLines] = useState<Line[]>(seed.lines);

  /* ── trucks (shipments, backlog F2): which fleet trucks carry this shipment ── */
  const isShipment = kind === 'shipment';
  const vehicles = useVehicles().data;
  const [planTrucks, setPlanTrucks] = useState<string[]>(() => [...new Set(seed.lines.map((l) => l.vehicle_id).filter((v): v is string => Boolean(v)))]);
  const [activeTruck, setActiveTruck] = useState<string | null>(() => seed.lines.find((l) => l.vehicle_id)?.vehicle_id ?? null);
  const activeTruckRef = useRef(activeTruck);
  activeTruckRef.current = activeTruck;
  const [baseDate, setBaseDate] = useState(seed.head.date);
  const [showExpected, setShowExpected] = useState(kind === 'receipt' && seed.lines.some((l) => l.expected));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<null | 'post' | 'reverse' | 'delete' | 'cancel'>(null);
  const [ackDelta, setAckDelta] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [flashKey, setFlashKey] = useState<string | null>(null);
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  const linesRef = useRef(lines);
  linesRef.current = lines;

  // Every truck a line names is in the plan; with no truck yet, the fleet's first active one.
  useEffect(() => {
    if (!isShipment) return;
    const named = [...new Set(lines.map((l) => l.vehicle_id).filter((v): v is string => Boolean(v)))];
    const missing = named.filter((v) => !planTrucks.includes(v));
    if (missing.length) setPlanTrucks((t) => [...t, ...missing]);
    else if (!planTrucks.length && editable && vehicles) {
      const first = vehicles.find((v) => v.is_active);
      if (first) setPlanTrucks([first.id]);
    }
  }, [isShipment, lines, planTrucks, vehicles, editable]);
  useEffect(() => {
    if (isShipment && (!activeTruck || !planTrucks.includes(activeTruck)) && planTrucks[0]) setActiveTruck(planTrucks[0]);
  }, [isShipment, activeTruck, planTrucks]);
  // One truck in the plan: every line travels on it (the user's rule, and the server's default).
  useEffect(() => {
    if (!isShipment || !editable || planTrucks.length !== 1) return;
    const only = planTrucks[0]!;
    if (lines.some((l) => l.item_id && !l.vehicle_id)) setLines((ls) => ls.map((l) => (l.item_id && !l.vehicle_id ? { ...l, vehicle_id: only } : l)));
  }, [isShipment, editable, planTrucks, lines]);
  const truckOptions: TruckOption[] = useMemo(
    () => (isShipment ? planTrucks.map((id) => vehicles?.find((v) => v.id === id)).filter((v): v is NonNullable<typeof v> => Boolean(v)).map((v) => ({ id: v.id, name: v.name, plate: v.plate })) : []),
    [isShipment, planTrucks, vehicles],
  );
  const lineItemIds = useMemo(() => (isShipment ? [...new Set(lines.map((l) => l.item_id).filter((x): x is string => Boolean(x)))] : []), [isShipment, lines]);
  const lineItems = useQueries({
    queries: lineItemIds.map((id) => ({
      queryKey: qk.item(id),
      queryFn: () => unwrap(api.GET('/api/v1/items/{item_id}', { params: { path: { item_id: id } } })) as Promise<ItemFull>,
    })),
  });
  const unitsKey = lineItems.map((q) => q.dataUpdatedAt).join(',');
  const truckLoads = useMemo(() => {
    if (!isShipment || !vehicles) return [];
    const units = new Map<string, ItemFull>();
    for (const q of lineItems) if (q.data) units.set(q.data.id, q.data);
    return summarize(vehicles.map(toSpec), planTrucks, lines, units);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShipment, vehicles, planTrucks, lines, unitsKey]);
  const overloaded = truckLoads.filter((t) => t.overKg || t.overSpots);
  const mountSig = useRef(JSON.stringify([seed.head, seed.lines.map(({ key: _k, ...l }) => l)]));
  const localSig = JSON.stringify([head, lines.map(({ key: _k, ...l }) => l)]);

  useFocusMode(editable);

  // Default partner for a new receipt when there is only one supplier.
  useEffect(() => {
    if (docIdRef.current || head.partner) return;
    if (kind === 'receipt' && suppliers.length === 1) setHead((h) => ({ ...h, partner: suppliers[0]!.id }));
  }, [head.partner, kind, suppliers]);

  /* ── focus: the empty line's item field (EDT-1) ── */
  const pendingFocus = useRef<string | null>(seed.focusFirst ? pickerId(seed.lines[0]!.key) : null);
  useEffect(() => {
    if (!pendingFocus.current) return;
    const el = document.getElementById(pendingFocus.current);
    if (el) {
      el.focus();
      pendingFocus.current = null;
    }
  });

  const reason = reasons.find((r) => r.code === head.reason);
  const effective = lines.filter((l) => l.item_id);

  /* Line effects are computed in LineRow (it has the item's unit tree); collect them here. */
  const [effects, setEffects] = useState<Record<string, LineEffect>>({});
  const negatives = Object.entries(effects).filter(([k, v]) => v.negative && effective.some((l) => l.key === k));
  const bigDeltas = Object.entries(effects).filter(
    ([k, v]) => v.deltaPct !== null && Math.abs(v.deltaPct) > 20 && lines.some((l) => l.key === k),
  );
  const onEffect = useCallback(
    (key: string, eff: LineEffect) => setEffects((m) => (JSON.stringify(m[key]) === JSON.stringify(eff) ? m : { ...m, [key]: eff })),
    [],
  );

  /* ── autosave (EDT-2) ── */
  const payload = useMemo(() => payloadOf(kind, head, lines, baseDate), [kind, head, lines, baseDate]);
  const headReady =
    kind === 'adjustment' ? Boolean(head.reason) : kind === 'transfer' ? Boolean(head.from && head.to && head.from !== head.to) : Boolean(head.partner);
  const creatable = headReady && payload.lines.length > 0;
  // A new document's first value counts as unsaved (a copied or prefilled draft still has to be created).
  const [armed, setArmed] = useState(Boolean(initialDoc));
  useEffect(() => setArmed(true), []);

  const onError = (e: unknown) => {
    if (e instanceof ApiError) {
      if (e.status === 409 && e.code === 'version.conflict') {
        toast.error('המסמך שונה בינתיים על ידי משתמש אחר. הטיוטה רועננה; בדוק ונסה שוב.');
        void reload();
        return;
      }
      if (e.code === 'stock.negative') {
        const p = e.problem as unknown as { item_id?: string; resulting_on_hand?: string };
        const it = allItems.find((i) => i.id === p.item_id);
        toast.error(
          it
            ? `הרישום נכשל: ${it.name_he.split(',')[0]} יגיע ליתרה שלילית (${p.resulting_on_hand ?? 0} יח׳ בסיס). היתרה השתנתה בינתיים או שהכמות גדולה מהמלאי.`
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

  const rememberSaved = (d: Doc) => {
    const created = !docIdRef.current;
    docIdRef.current = d.id;
    versionRef.current = d.version;
    qc.setQueryData(qk.doc(d.id), d);
    void qc.invalidateQueries({ queryKey: qk.docs, predicate: (q) => q.queryKey[1] === 'list' || q.queryKey[1] === 'index' });
    if (created) {
      setDocId(d.id);
      // Same screen, now at the draft's own address — without remounting (focus and open pickers stay).
      window.history.replaceState(window.history.state, '', `/documents/${d.id}`);
    }
  };

  async function send(p: Payload): Promise<Doc> {
    const ls = p.lines.map((l) => ({
      item_id: l.item_id,
      qty: l.qty,
      uom_code: l.uom_code,
      note: l.note,
      ...(kind === 'receipt' && l.expected ? { expected_qty: l.expected } : {}),
      ...(kind === 'shipment' && l.vehicle_id ? { vehicle_id: l.vehicle_id } : {}),
      ...(kind === 'transfer' ? { location_from_id: l.from, location_to_id: l.to } : {}),
    }));
    const occurred_at = p.date
      ? p.date === toDateInput(new Date())
        ? new Date().toISOString()
        : new Date(`${p.date}T12:00:00+02:00`).toISOString()
      : undefined;
    const common = { external_ref: p.external_ref || null, notes: p.notes || null, ...(occurred_at ? { occurred_at } : {}) };
    const id = docIdRef.current;
    if (!id) {
      if (kind === 'receipt')
        return unwrap(api.POST('/api/v1/receipts', { body: { ...common, supplier_id: p.partner, lines: ls } as never })) as Promise<Doc>;
      if (kind === 'shipment')
        return unwrap(api.POST('/api/v1/shipments', { body: { ...common, customer_id: p.partner, lines: ls } as never })) as Promise<Doc>;
      if (kind === 'transfer')
        return unwrap(
          api.POST('/api/v1/transfers', { body: { notes: common.notes, ...(occurred_at ? { occurred_at } : {}), lines: ls } as never }),
        ) as Promise<Doc>;
      return unwrap(
        api.POST('/api/v1/adjustments', {
          body: { notes: common.notes, ...(occurred_at ? { occurred_at } : {}), reason_code: p.reason, lines: ls } as never,
        }),
      ) as Promise<Doc>;
    }
    return unwrap(
      api.PATCH('/api/v1/documents/{document_id}', {
        params: { path: { document_id: id } },
        body: {
          version: versionRef.current,
          ...(kind === 'transfer' ? { notes: common.notes, ...(occurred_at ? { occurred_at } : {}) } : common),
          ...(kind === 'adjustment' ? { reason_code: p.reason } : kind === 'transfer' ? {} : { partner_id: p.partner }),
          lines: ls,
        } as never,
      }),
    ) as Promise<Doc>;
  }

  const auto = useAutosave<Payload>({
    value: armed ? payload : EMPTY_PAYLOAD,
    enabled: editable && creatable && !leaveTo,
    save: async (p) => {
      try {
        rememberSaved(await send(p));
      } catch (e) {
        onError(e);
        throw e;
      }
    },
  });

  /** After a 409: the server's copy replaces the form, and counts as saved. */
  async function reload() {
    const id = docIdRef.current;
    if (!id) return;
    const fresh = await qc.fetchQuery({
      queryKey: qk.doc(id),
      staleTime: 0,
      queryFn: () => unwrap(api.GET('/api/v1/documents/{document_id}', { params: { path: { document_id: id } } })) as Promise<Doc>,
    });
    versionRef.current = fresh.version;
    const h = headFromDoc(fresh);
    const ls = linesFromDoc(fresh, (itemId) => qc.getQueryData<ItemFull>(qk.item(itemId))?.units);
    const next = ls.length ? ls : [newLine({ sign: kind === 'adjustment' ? -1 : 1 })];
    setHead(h);
    setLines(next);
    setBaseDate(h.date);
    auto.reset(payloadOf(kind, h, next, h.date));
  }

  // In-app navigation with unsaved edits asks first; so does closing the tab.
  const unsaved = editable && !leaveTo && (docIdRef.current ? auto.dirty || auto.status === 'saving' : localSig !== mountSig.current);
  const guard = useUnsavedGuard(unsaved);
  useEffect(() => {
    if (leaveTo) navigate(leaveTo);
  }, [leaveTo, navigate]);

  function validate(forPost: boolean) {
    const e: Record<string, string> = {};
    if (hasPartnerKind(kind) && !head.partner) e.partner = kind === 'receipt' ? 'בחר ספק' : 'בחר לקוח';
    if (kind === 'transfer') {
      if (!head.from) e.from = 'בחר מאיפה הסחורה יוצאת';
      if (!head.to) e.to = 'בחר לאן הסחורה עוברת';
      else if (head.from && head.from === head.to) e.to = 'המקור והיעד זהים. בחר מיקום אחר.';
    }
    if (kind === 'adjustment' && !head.reason) e.reason = 'בחר סיבה. כל התאמה נרשמת עם סיבה.';
    if (reason?.requires_note && !head.notes.trim()) e.notes = `הסיבה „${reason.name_he}” דורשת הערה`;
    if (!effective.length) e.lines = 'הוסף לפחות שורה אחת עם מוצר';
    lines.forEach((l) => {
      if (!l.item_id) return;
      if (!isPositiveQty(l.qty)) e[`qty:${l.key}`] = 'הזן כמות גדולה מ-0';
      if (!l.uom_code) e[`uom:${l.key}`] = 'בחר יחידה';
    });
    if (forPost && !allowNegative && negatives.length) e.lines = 'יש שורות שיגרמו ליתרה שלילית. תקן את הכמות או רשום קודם קבלה.';
    if (forPost && bigDeltas.length && !ackDelta) e.ack = 'סמן שבדקת את ההפרש מההזמנה';
    if (forPost && overloaded.length)
      e.trucks = overloaded
        .map((t) => (t.overKg ? `${t.vehicle.name} מעל המשקל המותר ב-${kgText(t.weightKg - t.vehicle.payloadKg)}` : `ב${t.vehicle.name} אין מקום ל-${t.pallets - t.spots} משטחים`))
        .join('. ');
    setErrors(e);
    if (e.notes && phone) setMoreOpen(true);
    if (Object.keys(e).length) toast.error(Object.values(e)[0]);
    return !Object.keys(e).length;
  }

  /** Saves now (Ctrl+S): creates the draft if it has to. */
  async function saveNow(): Promise<boolean> {
    if (!creatable) {
      validate(false);
      return false;
    }
    const ok = await auto.flush();
    if (ok && docIdRef.current) toast.success('הטיוטה נשמרה');
    return ok && Boolean(docIdRef.current);
  }

  /** Flushes autosave and returns the saved version to act on. */
  async function ensureSaved(): Promise<string> {
    if (!(await auto.flush())) throw HANDLED;
    if (!docIdRef.current) {
      try {
        rememberSaved(await send(payload));
        auto.reset(payload);
      } catch (e) {
        onError(e);
        throw HANDLED;
      }
    }
    return docIdRef.current!;
  }

  const afterAction = (e: unknown) => {
    setConfirm(null);
    if (e !== HANDLED) onError(e);
  };

  const post = useMutation({
    mutationFn: async () => {
      const id = await ensureSaved();
      return unwrap(
        api.POST('/api/v1/documents/{document_id}/post', { params: { path: { document_id: id } }, body: { version: versionRef.current } }),
      ) as Promise<Doc>;
    },
    onSuccess: async (d) => {
      setConfirm(null);
      versionRef.current = d.version;
      qc.setQueryData(qk.doc(d.id), d);
      await invalidateStock();
      void qc.invalidateQueries({ queryKey: ['docks'] }); // the server released the ramps
      const moves = d.lines.reduce((s, l) => s + l.moves.length, 0);
      toast.success(`${meta.one} ${d.display_number} ${meta.posted}: ${movesText(moves)} במלאי`);
    },
    onError: afterAction,
  });

  const approve = useMutation({
    mutationFn: async () => {
      const id = await ensureSaved();
      return unwrap(
        api.POST('/api/v1/documents/{document_id}/approve', { params: { path: { document_id: id } }, body: { version: versionRef.current } }),
      ) as Promise<Doc>;
    },
    onSuccess: (d) => {
      versionRef.current = d.version;
      qc.setQueryData(qk.doc(d.id), d);
      void qc.invalidateQueries({ queryKey: qk.docs, predicate: (q) => q.queryKey[1] === 'list' });
      toast.success('המסמך אושר וממתין לרישום');
    },
    onError: afterAction,
  });

  const reverse = useMutation({
    mutationFn: () =>
      unwrap(api.POST('/api/v1/documents/{document_id}/reverse', { params: { path: { document_id: cur!.id } } })) as Promise<Doc>,
    onSuccess: async (d) => {
      setConfirm(null);
      await invalidateStock();
      void qc.invalidateQueries({ queryKey: ['docks'] });
      toast.success(`נרשמה תנועה הפוכה: ${meta.one} ${d.display_number}`);
      navigate(`/documents/${d.id}`);
    },
    onError: afterAction,
  });

  const remove = useMutation({
    mutationFn: () => unwrap(api.DELETE('/api/v1/documents/{document_id}', { params: { path: { document_id: docIdRef.current! } } })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.docs, predicate: (q) => q.queryKey[1] === 'list' });
      void qc.invalidateQueries({ queryKey: ['docks'] });
      toast.success('הטיוטה נמחקה');
      setLeaveTo(meta.path);
    },
    onError: afterAction,
  });

  const cancelDoc = useMutation({
    mutationFn: () =>
      unwrap(
        api.POST('/api/v1/documents/{document_id}/cancel', { params: { path: { document_id: cur!.id } }, body: { version: versionRef.current } }),
      ) as Promise<Doc>,
    onSuccess: (d) => {
      setConfirm(null);
      versionRef.current = d.version;
      qc.setQueryData(qk.doc(d.id), d);
      void qc.invalidateQueries({ queryKey: qk.docs, predicate: (q) => q.queryKey[1] === 'list' });
      toast.success(`${meta.one} בוטלה. המלאי לא השתנה.`);
    },
    onError: afterAction,
  });

  const locations = (useLocations().data ?? []).filter((l) => l.kind === 'internal');
  const locName = (id: string) => locations.find((l) => l.id === id)?.name ?? look.location.get(id)?.name ?? '';
  const mixedRoutes = kind === 'transfer' && new Set(lines.filter((l) => l.from || l.to).map((l) => `${l.from}>${l.to}`)).size > 1;
  const routeText = mixedRoutes ? 'כמה מסלולים' : kind === 'transfer' && head.from && head.to ? `${locName(head.from)} ← ${locName(head.to)}` : null;

  const busy = post.isPending || approve.isPending;
  const canApproveOnly = needsApproval && cur?.status !== 'approved';
  const requestPost = () => {
    if (!editable || busy) return;
    if (canApproveOnly) {
      if (validate(true)) approve.mutate();
    } else if (validate(true)) setConfirm('post');
  };

  useHotkeys(
    {
      'mod+s': () => void saveNow(),
      'mod+enter': () => (confirm === 'post' ? !post.isPending && post.mutate() : requestPost()),
    },
    { enabled: editable },
  );

  /* ── lines ── */
  const defaultSign: 1 | -1 = kind === 'adjustment' ? -1 : 1;
  const changeLine = useCallback((key: string, p: Partial<Line>) => setLines((ls) => ls.map((x) => (x.key === key ? { ...x, ...p } : x))), []);
  const addLine = () => {
    const l = newLine({ sign: defaultSign, vehicle_id: isShipment ? activeTruck : null });
    pendingFocus.current = pickerId(l.key);
    setLines((ls) => [...ls, l]);
  };
  /** Enter in a quantity: the next empty line's item field, or a new line (EDT-1). */
  const onQtyEnter = (key: string) => {
    const ls = linesRef.current;
    const i = ls.findIndex((l) => l.key === key);
    const next = ls[i + 1];
    if (next && !next.item_id) document.getElementById(pickerId(next.key))?.focus();
    else if (next) document.getElementById(qtyId(next.key))?.focus();
    else addLine();
  };

  /** A scanned barcode: +1 on the item's line, else the first empty line, else a new one (EDT-1). */
  /** A scanned delivery note: header fields and matched lines fill in; unmatched rows go to the notes. */
  const onReceiptScan = useCallback((o: ScanOutcome) => {
    setHead((h) => ({
      ...h,
      partner: o.partner?.id ?? h.partner,
      external_ref: o.externalRef ?? h.external_ref,
      date: o.date ?? h.date,
      notes: o.unmatched.length ? [h.notes, unmatchedText(o.unmatched)].filter(Boolean).join('\n') : h.notes,
    }));
    setLines((ls) => {
      const kept = ls.filter((l) => l.item_id);
      const next = kept.map((l) => {
        const hit = o.rows.find((r) => r.item.id === l.item_id);
        return hit && l.uom_code === hit.item.display_uom_code ? { ...l, qty: incQty(l.qty || '0', hit.qty) } : l;
      });
      for (const r of o.rows) if (!kept.some((l) => l.item_id === r.item.id)) next.push(newLine({ item_id: r.item.id, qty: r.qty, uom_code: r.item.display_uom_code, note: r.note }));
      return next.length ? next : [newLine({ sign: 1 })];
    });
  }, []);

  const onScan = useCallback(
    async (code: string): Promise<string | null> => {
      let it: Item | null;
      try {
        it = await itemByBarcode(code);
      } catch {
        toast.error('אין חיבור לשרת. הברקוד לא נבדק; נסה שוב.');
        scanFeedback(false);
        return null;
      }
      if (!it || !it.is_active) {
        toast.error(`הברקוד ${code} לא נמצא בקטלוג`);
        scanFeedback(false);
        return `הברקוד ${code} לא נמצא`;
      }
      const ls = linesRef.current;
      const hit = ls.find((l) => l.item_id === it.id);
      const empty = ls.find((l) => !l.item_id);
      let key: string;
      let qty: string;
      let unit: string;
      let next: Line[];
      if (hit) {
        key = hit.key;
        qty = incQty(hit.qty);
        unit = hit.uom_code;
        next = ls.map((l) => (l === hit ? { ...l, qty } : l));
      } else if (empty) {
        key = empty.key;
        qty = '1';
        unit = it.display_uom_code;
        next = ls.map((l) => (l === empty ? { ...l, item_id: it.id, uom_code: it.display_uom_code, qty } : l));
      } else {
        const l = newLine({ item_id: it.id, uom_code: it.display_uom_code, qty: '1', sign: defaultSign, vehicle_id: kind === 'shipment' ? activeTruckRef.current : null });
        key = l.key;
        qty = '1';
        unit = it.display_uom_code;
        next = [...ls, l];
      }
      // Applied by key, so a field restored a moment ago (restoreField) is not overwritten.
      setLines((cur) => {
        if (cur.some((l) => l.key === key)) return cur.map((l) => (l.key === key ? { ...next.find((n) => n.key === key)!, qty: hit ? incQty(l.qty) : qty } : l));
        return [...cur, next.find((n) => n.key === key)!];
      });
      setFlashKey(null);
      requestAnimationFrame(() => setFlashKey(key));
      scanFeedback(true);
      const text = `${shortName(it.name_he)} · ${qty} ${unitName(unit, Number(qty) || 2, true)}`;
      toast.success(`נסרק: ${text}`, { id: 'scan' });
      return text;
    },
    [defaultSign, kind],
  );

  /* ── the load planner's actions (shipments) ── */
  const plannerRemove = useCallback((key: string) => setLines((ls) => removePlannerLine(ls, key)), []);
  const plannerReplace = useCallback((next: PlannerLineInput[]) => setLines(replacePlannerLines(next)), []);
  // The warehouse frame's view of this editor: its lines and its posting (one source of truth, not a second draft).
  const sceneLines = useMemo(() => lines.filter((l) => l.item_id && num(l.qty) > 0), [lines]);
  // What the adapter calls goes through a ref, so the adapter itself only changes with what it shows.
  const act = useRef<{ validate: typeof validate; post: () => Promise<unknown>; approve: () => Promise<unknown>; uomOf: (itemId: string) => string }>({ validate, post: post.mutateAsync, approve: approve.mutateAsync, uomOf: () => 'pallet' });
  act.current = {
    validate,
    post: post.mutateAsync,
    approve: approve.mutateAsync,
    uomOf: (itemId) => {
      const units = qc.getQueryData<ItemFull>(qk.item(itemId))?.units;
      return !units || units.some((u) => u.uom_code === 'pallet') ? 'pallet' : (itemMap.get(itemId)?.display_uom_code ?? 'pallet');
    },
  };
  const shipmentDraft: ShipmentDraftApi = useMemo(
    () => ({
      doc: cur,
      lines: sceneLines,
      add: (itemId, vehicleId) => {
        const key = linesRef.current.find((l) => l.item_id === itemId && l.vehicle_id === vehicleId)?.key ?? newLine().key;
        const uom = act.current.uomOf(itemId);
        setLines((ls) => addPlannerLine(ls, itemId, vehicleId, uom, key));
        return key;
      },
      setQty: (key, qty) => changeLine(key, { qty }),
      remove: plannerRemove,
      move: (key, vehicleId) => changeLine(key, { vehicle_id: vehicleId }),
      replace: plannerReplace,
      trucks: planTrucks,
      addTruck: (vehicleId) => setPlanTrucks((t) => (t.includes(vehicleId) ? t : [...t, vehicleId])),
      removeTruck: (vehicleId, to) => {
        if (to) setLines((ls) => ls.map((l) => (l.vehicle_id === vehicleId ? { ...l, vehicle_id: to } : l)));
        setPlanTrucks((t) => t.filter((x) => x !== vehicleId));
      },
      // The editor already said what went wrong (field errors, or the post's own toast): the panel stays quiet.
      post: async () => {
        if (!act.current.validate(true)) throw new HandledError();
        await act.current.post().catch(() => Promise.reject(new HandledError()));
      },
      needsApproval: canApproveOnly,
      approve: async () => {
        if (!act.current.validate(true)) throw new HandledError();
        await act.current.approve().catch(() => Promise.reject(new HandledError()));
      },
      status: auto.status,
      // The editor handles a 409 itself (its own banner); the panel never sees one.
      conflict: false,
    }),
    [cur, sceneLines, planTrucks, canApproveOnly, auto.status, changeLine, plannerRemove, plannerReplace],
  );

  const restoreField = useCallback((el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const id = el.id;
    if (id.startsWith('qty-')) return changeLine(id.slice(4), { qty: value });
    if (id === 'd-ref') return setHead((h) => ({ ...h, external_ref: value }));
    if (id === 'd-notes') return setHead((h) => ({ ...h, notes: value }));
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, [changeLine]);

  // Page-wide scanner: a fast burst ending in Enter, wherever the focus is (EDT-1).
  useEffect(() => {
    if (!editable) return;
    const det = new ScanDetector();
    let snap: { el: HTMLInputElement | HTMLTextAreaElement; value: string } | null = null;
    const on = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return det.reset();
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('[data-scanner="own"]') || document.querySelector('[role="dialog"]')) return det.reset();
      const now = e.timeStamp || performance.now();
      if (e.key.length === 1 && det.isBurstStart(now))
        snap = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement ? { el: t, value: t.value } : null;
      const code = det.key(e.key, now);
      if (!code) return;
      e.preventDefault();
      e.stopPropagation();
      // The scanner typed into a field: put the field back as it was (through state for our own fields).
      if (snap && snap.el.value !== snap.value) restoreField(snap.el, snap.value);
      snap = null;
      void onScan(code);
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [editable, onScan, restoreField]);

  /** EDT-4: lines of the partner's last document; existing items are kept. */
  const copyFrom = (d: Doc) => {
    const active = new Set(allItems.filter((i) => i.is_active).map((i) => i.id));
    const have = new Set(linesRef.current.filter((l) => l.item_id).map((l) => l.item_id));
    const add = d.lines
      .filter((l) => active.has(l.item_id) && !have.has(l.item_id))
      .map((l) => newLine({ item_id: l.item_id, qty: l.qty.replace(/^-/, ''), uom_code: l.uom_code, sign: defaultSign }));
    setLines((ls) => [...ls.filter((l) => l.item_id), ...add]);
    toast.success(`הועתקו ${linesText(add.length)}${d.display_number ? ` מ-${d.display_number}` : ''}. בדוק את הכמויות.`);
  };

  /* ── header ── */
  const partnerName = head.partner ? (look.partner.get(head.partner) ?? null) : null;
  const refDoc = useDocDetail(cur?.ref_document_id ?? undefined).data;
  const reversedBy = useDocDetail(cur?.reversed_by_document_id ?? undefined).data;
  const title = cur?.display_number ? (
    <>
      {meta.one} <span className="ltr tnum">{cur.display_number}</span>
    </>
  ) : cur ? (
    `טיוטת ${meta.one}`
  ) : kind === 'receipt' ? (
    'קבלת סחורה חדשה'
  ) : kind === 'shipment' ? (
    'משלוח חדש'
  ) : kind === 'transfer' ? (
    'העברה חדשה'
  ) : (
    'התאמת מלאי חדשה'
  );

  const lineCount = effective.length;
  const postBody =
    kind === 'receipt'
      ? `ירשום ${lineCount === 1 ? 'תנועת כניסה אחת' : `${lineCount} תנועות כניסה`} מ${partnerName ?? 'הספק'} למחסן ויעדכן יתרות.`
      : kind === 'shipment'
        ? `ירשום ${lineCount === 1 ? 'תנועת יציאה אחת' : `${lineCount} תנועות יציאה`} מהמחסן ל${partnerName ?? 'לקוח'} ויוריד מהמלאי.`
        : kind === 'transfer'
          ? `יעביר ${linesText(lineCount)} מ${locName(head.from) || 'המקור'} אל ${locName(head.to) || 'היעד'}. הכמות הכוללת במלאי לא משתנה.`
          : `ירשום ${lineCount === 1 ? 'תנועת התאמה אחת' : `${lineCount} תנועות התאמה`} (${reason?.name_he ?? 'סיבה'}) ויעדכן יתרות.`;

  const canDuplicate = Boolean(cur) && cur!.source !== 'reversal' && cur!.lines.length > 0;
  const overflow: OverflowItem[] = editable
    ? []
    : [
        ...(canDuplicate
          ? [{ label: 'שכפל כטיוטה', icon: <Copy />, onSelect: () => navigate(`${meta.path}/new?copy=${cur!.id}`) }]
          : []),
        { label: 'הדפס', icon: <Printer />, shortcut: 'Ctrl P', onSelect: () => window.print() },
        { label: 'תנועות המלאי של המסמך', icon: <FileText />, onSelect: () => navigate(`/moves?document=${cur!.id}`) },
      ];

  const partnerObj =
    kind === 'receipt'
      ? suppliers.find((s) => s.id === head.partner)
      : kind === 'shipment'
        ? customers.find((c) => c.id === head.partner)
        : undefined;

  /* ── header fields; on a phone only the partner (or reason) shows, the rest folds (EDT-6) ── */
  const locationSelect = (which: 'from' | 'to', label: string) => (
    <Field label={label} htmlFor={`d-${which}`} required={editable} error={errors[which]}>
      {editable ? (
        <Select
          id={`d-${which}`}
          value={head[which]}
          invalid={!!errors[which]}
          onChange={(e) => {
            const v = e.target.value;
            setHead((h) => ({ ...h, [which]: v }));
            // One route for all lines from now on (see Line.from).
            setLines((ls) => ls.map((l) => ({ ...l, from: '', to: '' })));
          }}
        >
          <option value="">בחר מיקום</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id} disabled={which === 'to' ? l.id === head.from : l.id === head.to}>
              {l.name}
            </option>
          ))}
        </Select>
      ) : (
        <ReadValueSlot>{locName(head[which]) || '—'}</ReadValueSlot>
      )}
    </Field>
  );
  const partnerField =
    kind === 'transfer' ? (
      <>
        {locationSelect('from', 'מאיפה')}
        {locationSelect('to', 'לאן')}
        {mixedRoutes && (
          <p className="text-[13px] text-signal sm:col-span-2" data-mixed-routes="">
            לשורות במסמך הזה יש מסלולים שונים, והם נשמרים כמו שהם. בחירת מקור או יעד כאן תחיל מסלול אחד על כל השורות.
          </p>
        )}
      </>
    ) : kind !== 'adjustment' ? (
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
          <ReadValueSlot>
            <Link to={`/${kind === 'receipt' ? 'suppliers' : 'customers'}/${head.partner}`} className="hover:text-bag hover:underline">
              {partnerName ?? '—'}
            </Link>
          </ReadValueSlot>
        )}
      </Field>
    ) : (
      <Field label="סיבה" htmlFor="d-reason" required={editable} error={errors.reason}>
        {editable ? (
          <Select id="d-reason" value={head.reason} invalid={!!errors.reason} onChange={(e) => setHead((h) => ({ ...h, reason: e.target.value }))}>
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
          <ReadValueSlot>{reason?.name_he ?? head.reason}</ReadValueSlot>
        )}
      </Field>
    );

  const otherFields = (
    <>
      {hasPartnerKind(kind) && (
        <Field
          label={kind === 'receipt' ? 'מס׳ תעודת משלוח של הספק' : 'מס׳ הזמנת הלקוח'}
          htmlFor="d-ref"
          hint={kind === 'receipt' && editable ? 'מונע רישום כפול של אותה תעודה' : undefined}
        >
          {editable ? (
            <>
              <Input
                id="d-ref"
                dir="ltr"
                className="tnum text-end"
                value={head.external_ref}
                onChange={(e) => setHead((h) => ({ ...h, external_ref: e.target.value }))}
              />
              <DuplicateRefNote kind={kind} partnerId={head.partner} externalRef={head.external_ref} selfId={cur?.id} />
            </>
          ) : (
            <ReadValueSlot>{head.external_ref ? <span className="ltr tnum">{head.external_ref}</span> : '—'}</ReadValueSlot>
          )}
        </Field>
      )}
      <Field label="תאריך" htmlFor="d-date">
        {editable ? (
          <>
            <Input
              id="d-date"
              type="date"
              max={toDateInput(new Date())}
              value={head.date}
              onChange={(e) => setHead((h) => ({ ...h, date: e.target.value }))}
              className="tnum"
            />
            <DateNotToday date={head.date} today={toDateInput(new Date())} onToday={() => setHead((h) => ({ ...h, date: toDateInput(new Date()) }))} />
          </>
        ) : (
          <ReadValueSlot>
            <span className="tnum">{cur ? fmtDate(cur.occurred_at) : ''}</span>
          </ReadValueSlot>
        )}
      </Field>
      <Field label="הערות" htmlFor="d-notes" error={errors.notes} className={kind === 'adjustment' ? 'sm:col-span-2 lg:col-span-2' : undefined}>
        {editable ? (
          <Input
            id="d-notes"
            value={head.notes}
            invalid={!!errors.notes}
            onChange={(e) => setHead((h) => ({ ...h, notes: e.target.value }))}
            placeholder={reason?.requires_note ? 'חובה עבור הסיבה הזו' : undefined}
          />
        ) : (
          <ReadValueSlot>{head.notes || '—'}</ReadValueSlot>
        )}
      </Field>
    </>
  );

  /* ── a posted (or cancelled) document reads as a record, not as a disabled form ── */
  const partnerLink = head.partner ? (
    <Link to={`/${kind === 'receipt' ? 'suppliers' : 'customers'}/${head.partner}`} className="font-semibold text-ink hover:text-bag hover:underline">
      {partnerName ?? '—'}
    </Link>
  ) : (
    '—'
  );
  const readFacts: [string, ReactNode, boolean?][] =
    editable || !cur
      ? []
      : [
          ...(kind === 'transfer'
            ? ([
                ['מאיפה', locName(head.from) || '—'],
                ['לאן', locName(head.to) || '—'],
              ] as [string, ReactNode][])
            : kind === 'adjustment'
              ? ([['סיבה', <span className="font-semibold">{reason?.name_he ?? head.reason}</span>]] as [string, ReactNode][])
              : ([[kind === 'receipt' ? 'ספק' : 'לקוח', partnerLink]] as [string, ReactNode][])),
          ...(hasPartnerKind(kind)
            ? ([[kind === 'receipt' ? 'מס׳ תעודת משלוח' : 'מס׳ הזמנה', head.external_ref ? <span className="ltr tnum">{head.external_ref}</span> : '—']] as [string, ReactNode][])
            : []),
          ['תאריך המסמך', <span className="tnum">{fmtDate(cur.occurred_at)}</span>],
          ...(head.notes ? ([['הערות', head.notes, kind !== 'transfer']] as [string, ReactNode, boolean][]) : []),
        ];

  const foldedSummary =[head.external_ref, head.date !== toDateInput(new Date()) ? head.date.split('-').reverse().join('.') : '', head.notes]
    .filter(Boolean)
    .join(' · ');

  const status = (() => {
    if (!editable) return null;
    if (negatives.length && !allowNegative) return <span className="text-[13px] text-danger">לא ניתן לרשום: יש יתרה שלילית</span>;
    if (auto.status === 'error' || auto.status === 'saving') return <SaveChip state={auto.status} onRetry={() => void auto.retry()} />;
    // Not saveable yet (a new form, pristine or half filled; or a draft whose last line was cleared): say what autosave waits for.
    // "Dirty" alone is not "saving": nothing is sent until the document can be created.
    if (!creatable && (auto.dirty || !docIdRef.current))
      return (
        <span className={cx('text-[13px] text-ink-2', !docIdRef.current && 'max-sm:hidden')} data-save-state="waiting">
          {kind === 'adjustment'
            ? 'יישמר אוטומטית כשתיבחר סיבה ותהיה שורה עם כמות'
            : kind === 'transfer'
              ? 'יישמר אוטומטית כשייבחרו מקור ויעד ותהיה שורה עם כמות'
              : `יישמר אוטומטית כשייבחר ${kind === 'receipt' ? 'ספק' : 'לקוח'} ותהיה שורה עם כמות`}
        </span>
      );
    // Saveable and changed: the autosave timer is running, the save goes out in a moment.
    if (auto.dirty) return <SaveChip state="saving" />;
    if (auto.status === 'saved') return <SaveChip state="saved" at={auto.savedAt ?? undefined} />;
    if (cur) return <SaveChip state="saved" at={new Date(cur.updated_at)} />;
    return <AutosaveStatusText auto={auto} />;
  })();

  const readyChecks: [string, boolean][] = [
    [
      kind === 'adjustment' ? 'נבחרה סיבה' : kind === 'transfer' ? 'נבחרו מקור ויעד שונים' : kind === 'receipt' ? 'נבחר ספק' : 'נבחר לקוח',
      kind === 'transfer' ? headReady : kind === 'adjustment' ? !!head.reason : !!head.partner,
    ],
    ['לכל שורה מוצר וכמות', effective.length > 0 && effective.every((l) => isPositiveQty(l.qty))],
    ['אין יתרה שלילית', allowNegative || negatives.length === 0],
    ...(isShipment && truckLoads.length ? ([['המשאיות בתוך המשקל והמקום', overloaded.length === 0]] as [string, boolean][]) : []),
    ...(bigDeltas.length ? ([['ההפרש מהצפוי אושר', ackDelta]] as [string, boolean][]) : []),
  ];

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
            {cur && <StatusChip status={cur.status} />}
            {cur?.ref_document_id && (
              <Link
                to={`/documents/${cur.ref_document_id}`}
                className="inline-flex h-6 items-center rounded-s bg-mist px-2 text-[12.5px] font-medium text-ink-2 hover:text-bag hover:underline"
              >
                מבטל את&nbsp;<span className="ltr tnum">{refDoc?.display_number ?? 'המסמך המקורי'}</span>
              </Link>
            )}
          </span>
        }
        meta={
          cur ? (
            <span className="flex flex-wrap gap-x-4 gap-y-1">
              <span>
                נוצר <span className="tnum">{fmtDateTime(cur.created_at)}</span>
              </span>
            </span>
          ) : undefined
        }
        overflow={overflow}
      />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-8 xl:grid-cols-[minmax(0,1fr)_320px] 2xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0">
          {!editable && cur && <RecordStrip doc={cur} reversedNumber={reversedBy?.display_number ?? null} />}
          {!editable && cur ? (
            <section aria-label="פרטי המסמך" className="mb-6 border-b border-line pb-5">
              <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
                {readFacts.map(([label, value, wide]) => (
                  <div key={label} className={cx('min-w-0', wide && 'max-sm:col-span-2')}>
                    <dt className="text-[12.5px] text-ink-2">{label}</dt>
                    <dd className="mt-0.5 break-words text-[15px] text-ink">{value}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : (
          <section className="mb-6 grid gap-4 rounded-m border border-line p-4 sm:grid-cols-2 sm:p-5 lg:grid-cols-4" aria-label="פרטי המסמך">
            {partnerField}
            {phone && editable ? (
              <details
                className="group"
                open={moreOpen}
                onToggle={(e) => setMoreOpen((e.currentTarget as HTMLDetailsElement).open)}
              >
                <summary className="flex h-10 cursor-pointer list-none items-center gap-2 text-[14px] font-medium text-bag">
                  <ListPlus className="size-4" aria-hidden />
                  פרטים נוספים
                  {foldedSummary && !moreOpen && <span className="truncate font-normal text-ink-2">{foldedSummary}</span>}
                </summary>
                <div className="mt-3 grid gap-4">{otherFields}</div>
              </details>
            ) : (
              otherFields
            )}
          </section>
          )}

          {editable && hasPartnerKind(kind) && head.partner && partnerName && !effective.length && (
            <LastDocCard kind={kind} partnerId={head.partner} partnerName={partnerName} onCopy={copyFrom} />
          )}

          {isShipment && (
            <div className="mb-6">
              <Suspense fallback={<Skeleton className="h-[200px] w-full" />}>
                <ShipmentWorld documentId={cur?.id} draft={shipmentDraft} truckId={activeTruck} onTruck={setActiveTruck} phone={phone} />
              </Suspense>
            </div>
          )}

          <section aria-labelledby="lines-h">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h2 id="lines-h" className="text-title-s font-semibold">
                שורות
              </h2>
              {editable && (
                <span className="text-[13px] text-ink-2 max-md:hidden">
                  {kind === 'adjustment' ? 'לכל שורה: הוספה או הפחתה, והיתרה שתתקבל.' : 'סורק ברקוד עובד בכל מקום בעמוד · Enter בכמות פותח שורה חדשה'}
                </span>
              )}
            </div>
            {editable && (
              <div className={cx('no-print mb-4 grid gap-3 [&>*]:mb-0', kind === 'receipt' ? 'max-md:grid-cols-2' : 'md:hidden')}>
                {kind === 'receipt' && <ReceiptScanCard items={allItems} suppliers={suppliers} onResult={onReceiptScan} />}
                <ScanButton onClick={() => setScanOpen(true)} />
              </div>
            )}
            {errors.trucks && (
              <p role="alert" className="mb-3 flex items-center gap-2 rounded-s bg-danger-tint px-3 py-2 text-[14px] text-danger">
                <TriangleAlert className="size-4 shrink-0" />
                {errors.trucks}
              </p>
            )}
            {errors.lines && (
              <p role="alert" className="mb-3 flex items-center gap-2 rounded-s bg-danger-tint px-3 py-2 text-[14px] text-danger">
                <TriangleAlert className="size-4 shrink-0" />
                {errors.lines}
              </p>
            )}
            <div className="overflow-x-auto rounded-m border border-line max-md:overflow-visible">
              <table className={cx('dt dt-stack doc-lines', editable ? 'min-w-[820px]' : 'doc-lines-read')}>
                <thead>
                  <tr>
                    <th scope="col" className="w-10 text-center">
                      #
                    </th>
                    <th scope="col" className={editable ? 'w-[38%] min-w-[200px]' : undefined}>
                      מוצר
                    </th>
                    {kind === 'adjustment' && <th scope="col">כיוון</th>}
                    <th scope="col" className={cx('num', editable ? 'w-32 min-w-[128px]' : 'w-40')}>
                      כמות
                    </th>
                    {editable && (
                      <th scope="col" className="w-40 min-w-[124px]">
                        יחידה
                      </th>
                    )}
                    {truckOptions.length > 0 && (
                      <th scope="col" className="w-44">
                        משאית
                      </th>
                    )}
                    {editable && showExpected && (
                      <th scope="col" className="num w-28" title="הכמות בתעודה או בהזמנה, להשוואה">
                        צפוי
                      </th>
                    )}
                    <th scope="col" className="num min-w-[100px]">
                      {editable ? 'במלאי כעת' : 'ביחידת בסיס'}
                    </th>
                    {editable && (
                      <th scope="col" className="num min-w-[100px]">
                        מלאי אחרי
                      </th>
                    )}
                    {editable && <th scope="col" className="w-12" aria-label="פעולות" />}
                  </tr>
                </thead>
                <tbody>
                  {editable || !cur
                    ? lines.map((l, i) => (
                        <LineRow
                          key={l.key}
                          n={i + 1}
                          kind={kind}
                          line={l}
                          errors={errors}
                          exclude={lines.filter((x) => x.key !== l.key && (!isShipment || x.vehicle_id === l.vehicle_id)).map((x) => x.item_id ?? '')}
                          trucks={truckOptions}
                          defaultUom={isShipment ? 'pallet' : undefined}
                          showExpected={showExpected}
                          flash={flashKey === l.key}
                          onChange={(p) => changeLine(l.key, p)}
                          onRemove={
                            lines.length > 1 || l.item_id
                              ? () => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : [newLine({ sign: l.sign })]))
                              : undefined
                          }
                          onEffect={(eff) => onEffect(l.key, eff)}
                          onQtyEnter={() => onQtyEnter(l.key)}
                        />
                      ))
                    : cur.lines.map((l, i) => <PostedRow key={l.id} n={i + 1} kind={kind} line={l} trucks={truckOptions} />)}
                </tbody>
              </table>
            </div>
            <LinesTotal lines={editable || !cur ? lines : cur.lines} />
            {editable && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button variant="quiet" size="s" icon={<Plus className="size-4" />} onClick={addLine}>
                  הוסף שורה
                </Button>
                {kind === 'receipt' && !showExpected && (
                  <span className="flex min-w-0 flex-wrap items-center gap-x-1">
                    <Button variant="quiet" size="s" onClick={() => setShowExpected(true)} aria-describedby="expected-hint">
                      השווה לכמות צפויה
                    </Button>
                    <span id="expected-hint" className="text-[12.5px] text-ink-2">
                      עמודה לכמות שהוזמנה; הפרש של יותר מ-20% יסומן לבדיקה
                    </span>
                  </span>
                )}
                {kind === 'receipt' && showExpected && (
                  <span className="text-[12.5px] text-ink-2">«צפוי»: הכמות בהזמנה או בתעודה. הפרש של יותר מ-20% יסומן לבדיקה לפני הרישום.</span>
                )}
              </div>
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
          doc={cur}
          editable={editable}
          partnerId={head.partner}
          reason={kind === 'transfer' ? routeText : (reason?.name_he ?? null)}
          lines={lines}
          effects={effects}
          allItems={allItems}
          checks={readyChecks}
        />
      </div>

      {/* Sticky actions (02 §7). On a phone in focus mode the tabs are gone, so it sits at the very bottom. */}
      <div
        role="region"
        aria-label="פעולות המסמך"
        className={cx(
          'no-print sticky z-20 -mx-4 mt-8 border-t border-line bg-paper/95 pb-[env(safe-area-inset-bottom)] backdrop-blur sm:-mx-6 md:-mx-8 lg:-mx-10',
          editable ? 'bottom-0' : 'bottom-[68px] md:bottom-0',
        )}
      >
        <div className="flex flex-wrap items-center gap-2 px-4 py-3 sm:px-6 md:px-8 lg:px-10">
          {editable ? (
            <>
              {cur?.status === 'draft' && (
                <Button variant="quiet" icon={<Trash2 className="size-4" />} onClick={() => setConfirm('delete')}>
                  <span className="max-sm:sr-only">מחק טיוטה</span>
                </Button>
              )}
              {cur?.status === 'approved' && (
                <Button variant="quiet" icon={<Ban className="size-4" />} onClick={() => setConfirm('cancel')}>
                  <span className="max-sm:sr-only">בטל מסמך</span>
                </Button>
              )}
              <ReadinessStrip checks={readyChecks} onShow={() => void validate(true)} />
              <span className="ms-auto min-w-0 truncate">{status}</span>
              {canApproveOnly ? (
                <Button variant="primary" onClick={requestPost} loading={approve.isPending} disabled={busy} data-doc-action="post">
                  אשר לרישום
                </Button>
              ) : (
                <Button
                  variant="primary"
                  data-doc-action="post"
                  onClick={requestPost}
                  disabled={busy || (!allowNegative && negatives.length > 0) || overloaded.length > 0}
                  title={overloaded.length ? 'יש משאית מעל המשקל או המקום המותר' : !allowNegative && negatives.length ? 'יש שורות שיגרמו ליתרה שלילית' : 'Ctrl+Enter'}
                >
                  {meta.post}
                </Button>
              )}
            </>
          ) : (
            <>
              {cur?.status === 'posted' && !cur.reversed_by_document_id && (
                <Button variant="quiet" icon={<Undo2 className="size-4" />} onClick={() => setConfirm('reverse')}>
                  תנועה הפוכה
                </Button>
              )}
              <Button
                className="ms-auto"
                variant="primary"
                icon={<Printer className="size-4" />}
                onClick={() => window.print()}
              >
                הדפס
              </Button>
            </>
          )}
        </div>
      </div>

      {cur && (
        <PrintSheet
          doc={cur}
          partner={partnerObj ? { name: partnerObj.name, phone: 'contacts' in partnerObj ? partnerObj.contacts[0]?.phone : null } : null}
          partnerLabel={kind === 'receipt' ? 'ספק' : kind === 'shipment' ? 'לקוח' : kind === 'transfer' ? 'מסלול' : 'סיבה'}
          reason={kind === 'transfer' ? routeText : (reason?.name_he ?? null)}
          items={itemMap}
        />
      )}

      <ScanDialog open={scanOpen} onOpenChange={setScanOpen} onScan={onScan} />
      <UnsavedChangesDialog
        guard={guard}
        body={auto.status === 'error' ? 'השמירה האחרונה נכשלה. אם תצא עכשיו השינויים יאבדו.' : 'השינויים עוד לא נשמרו. אם תצא עכשיו הם יאבדו.'}
      />
      <ConfirmDialog
        open={confirm === 'post'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`${meta.post}?`}
        body={
          <>
            <p>{postBody}</p>
            <PostImpact kind={kind} lines={effective} effects={effects} items={allItems} />
            <p>
              לא ניתן לערוך לאחר מכן, רק לתקן בתנועה הפוכה. <span className="text-[12.5px] text-ink-3">Ctrl+Enter לרישום</span>
            </p>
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
            תיווצר ותירשם {meta.one} חדשה שמבטלת את {cur?.display_number}:{' '}
            {kind === 'receipt' ? 'הכמויות יירדו מהמלאי' : kind === 'shipment' ? 'הכמויות יחזרו למלאי' : 'ההתאמה תתהפך'}. המסמך המקורי נשאר
            בספר התנועות, מקושר לביטול.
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
      <ConfirmDialog
        open={confirm === 'cancel'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="לבטל את המסמך?"
        body={<p>המסמך אושר אבל עוד לא נרשם, כך שהמלאי לא משתנה. הוא יישאר ברשימה במצב „בוטל” ולא יהיה אפשר לרשום אותו.</p>}
        confirm="בטל מסמך"
        tone="danger"
        onConfirm={() => cancelDoc.mutate()}
        loading={cancelDoc.isPending}
      />
    </div>
  );
}

/**
 * The line under a finished document's title: what happened to the stock, when and by whom, and the way
 * to its moves. A reversed document says so first, with a link to the reversal.
 */
function RecordStrip({ doc, reversedNumber }: { doc: Doc; reversedNumber: string | null }) {
  const moves = doc.lines.reduce((s, l) => s + l.moves.length, 0);
  const me = useMe().data;
  // Only a name we can show: the API gives the poster's id, and there is no user directory yet.
  const by = doc.posted_by && me && doc.posted_by === me.id ? me.display_name : null;
  if (doc.status === 'cancelled')
    return (
      <p data-record="cancelled" className="mb-5 flex items-center gap-2 rounded-m bg-mist px-4 py-3 text-[14px] text-ink-2">
        <Ban className="size-4 shrink-0" aria-hidden />
        המסמך בוטל לפני שנרשם. המלאי לא השתנה.
      </p>
    );
  if (doc.status !== 'posted') return null;
  const reversed = Boolean(doc.reversed_by_document_id);
  return (
    <div
      data-record={reversed ? 'reversed' : 'posted'}
      className={cx(
        'mb-5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-m px-4 py-3 text-[14px]',
        reversed ? 'bg-danger-tint text-ink' : 'bg-bag-tint/60 text-ink',
      )}
    >
      {reversed ? (
        <>
          <Undo2 className="size-4 shrink-0 text-danger" aria-hidden />
          <Link to={`/documents/${doc.reversed_by_document_id}`} className="font-semibold text-danger hover:underline">
            בוטל ב-<span className="ltr tnum">{reversedNumber ?? 'תנועה הפוכה'}</span>
          </Link>
          <span className="text-ink-2">התנועה ההפוכה החזירה את המלאי למצבו שלפני המסמך.</span>
        </>
      ) : (
        <>
          <CircleCheck className="size-4 shrink-0 text-bag" aria-hidden />
          <span className="min-w-0 text-ink-2">
            <span className="font-semibold text-bag">נרשם במלאי</span>
            {[doc.posted_at ? fmtDateTime(doc.posted_at) : null, by ? `על ידי ${by}` : null, movesText(moves)]
              .filter(Boolean)
              .map((t) => (
                <span key={t} className="tnum">
                  {' · '}
                  {t}
                </span>
              ))}
          </span>
        </>
      )}
      <Link to={`/moves?document=${doc.id}`} className="ms-auto inline-flex items-center gap-1 font-medium text-bag hover:underline">
        <FileText className="size-4" aria-hidden />
        הצג בספר התנועות
      </Link>
    </div>
  );
}

function ReadValueSlot({ children }: { children: ReactNode }) {
  return <div className="flex h-10 items-center text-[15px] text-ink">{children}</div>;
}
