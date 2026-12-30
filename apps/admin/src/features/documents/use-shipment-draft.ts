import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, unwrap, type Doc, type ItemFull } from '@/api/client';
import { toast } from 'sonner';
import { qk, useAllItems, useInvalidateStock, useShape } from '@/api/hooks';
import { useAutosave, type AutosaveStatus } from '@/lib/forms';
import { addPlannerLine, newLine, removePlannerLine, replacePlannerLines, type Line, type PlannerLineInput } from './lines';
import { incQty, isPositiveQty } from './logic';
import { useDocDetail } from './shared';

/* ═══ The hook ════════════════════════════════════════════════════════ */

/** Changes since the last successful save; replayed onto the server's copy after a 409. */
type Op =
  | { t: 'add'; itemId: string; vehicleId: string; uom: string; key: string }
  | { t: 'qty'; key: string; qty: string }
  | { t: 'remove'; key: string }
  | { t: 'move'; key: string; vehicleId: string }
  | { t: 'replace'; lines: Line[] };

function applyOp(ls: Line[], op: Op): Line[] {
  switch (op.t) {
    case 'add':
      return addPlannerLine(ls, op.itemId, op.vehicleId, op.uom, op.key);
    case 'qty':
      return ls.map((l) => (l.key === op.key ? { ...l, qty: op.qty } : l));
    case 'remove':
      return removePlannerLine(ls, op.key, false);
    case 'move':
      return ls.map((l) => (l.key === op.key ? { ...l, vehicle_id: op.vehicleId } : l));
    case 'replace':
      return op.lines;
  }
}
const replay = (base: Line[], ops: Op[]) => ops.reduce(applyOp, base);

type Saved = { item_id: string; qty: string; uom_code: string; vehicle_id: string | null; note: string | null };
type Payload = { lines: Saved[] };
const EMPTY: Payload = { lines: [] };
const NO_TRUCKS: string[] = [];

function payloadOf(lines: Line[]): Payload {
  return {
    lines: lines
      .filter((l) => l.item_id && l.uom_code && isPositiveQty(l.qty))
      .map((l) => ({ item_id: l.item_id!, qty: incQty(l.qty, '0'), uom_code: l.uom_code, vehicle_id: l.vehicle_id, note: l.note.trim() || null })),
  };
}

const fromDoc = (doc: Doc, keep: Line[] = []): Line[] => {
  const spare = [...keep];
  return doc.lines.map((l) => {
    // A line that is still there keeps its key, so what the screen points at does not jump.
    const at = spare.findIndex((k) => k.item_id === l.item_id && k.vehicle_id === (l.vehicle_id ?? null));
    const key = at >= 0 ? spare.splice(at, 1)[0]!.key : undefined;
    return newLine({ ...(key ? { key } : {}), item_id: l.item_id, qty: l.qty, uom_code: l.uom_code, sign: 1, note: l.note ?? '', vehicle_id: l.vehicle_id ?? null });
  });
};

const isConflict = (e: unknown) => e instanceof ApiError && e.status === 409 && e.code === 'version.conflict';

/** A failure the screen has already told the person about: whoever catches it must not say it again. */
export class HandledError extends Error {
  constructor() {
    super('handled');
  }
}

export type ShipmentDraft = {
  doc: Doc | undefined;
  lines: Line[];
  /** One pallet (one display unit when the item has no pallet unit) of the item on the truck; returns the line's key. */
  add: (itemId: string, vehicleId: string) => string;
  setQty: (lineKey: string, qty: string) => void;
  remove: (lineKey: string) => void;
  move: (lineKey: string, vehicleId: string) => void;
  replace: (lines: PlannerLineInput[]) => void;
  /** Trucks of this shipment that no line names yet (the editor's plan; the map has none: a ramp row holds them). */
  trucks: string[];
  /** A truck joins the shipment (before it has a line). */
  addTruck: (vehicleId: string) => void;
  /** A truck leaves the shipment; its lines go to `to`. Without `to` it must have none left. */
  removeTruck: (vehicleId: string, to?: string) => void;
  /** Saves what is pending, then posts. Rejects with `HandledError` when the failure was already reported. */
  post: () => Promise<void>;
  /** The tenant asks for approval before posting, and this draft is not approved yet: approve, do not post. */
  needsApproval: boolean;
  /** Saves what is pending, then approves (the same action as the editor's "אשר לרישום"). */
  approve: () => Promise<void>;
  status: AutosaveStatus;
  /** Someone else changed the draft twice over; the server's copy was adopted and the pending changes dropped. */
  conflict: boolean;
};

/**
 * What a screen that loads a shipment needs from its draft. The hook returns it; the shipment editor
 * passes an adapter with the same shape, so the loading panel takes this, not the hook.
 */
export type ShipmentDraftApi = ShipmentDraft;

/**
 * A shipment draft's lines and their autosave, for screens that edit it directly (the warehouse map).
 * One save in flight; changes made meanwhile are coalesced (300 ms) and go out with the version the
 * previous save returned. On `409 version.conflict` the draft is refetched, the changes since the
 * last successful save are re-applied to the fresh lines and saved once more; if that conflicts too,
 * `conflict` is set and the server's copy is adopted.
 */
export function useShipmentDraft(documentId: string): ShipmentDraft {
  const qc = useQueryClient();
  const invalidateStock = useInvalidateStock();
  const allItems = useAllItems().data;
  const doc = useDocDetail(documentId).data;
  const needsApproval = (useShape().data?.rules.require_approval_before_post ?? false) && doc?.status !== 'approved';

  const baseRef = useRef<Line[]>([]);
  const opsRef = useRef<Op[]>([]);
  const versionRef = useRef(0);
  const retriedRef = useRef(false);
  const adoptRef = useRef(false);
  const [lines, setLinesState] = useState<Line[]>([]);
  const linesRef = useRef(lines);
  const renderedOps = useRef(0);
  const [ready, setReady] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [nonce, setNonce] = useState(0);

  const setLines = useCallback((ls: Line[]) => {
    linesRef.current = ls;
    setLinesState(ls);
  }, []);
  const refresh = useCallback(() => setLines(replay(baseRef.current, opsRef.current)), [setLines]);

  const payload = useMemo(() => payloadOf(lines), [lines]);
  renderedOps.current = opsRef.current.length;
  const editable = Boolean(doc && (doc.status === 'draft' || doc.status === 'approved'));

  const auto = useAutosave<Payload>({
    value: ready ? payload : EMPTY,
    enabled: ready && editable,
    coalesceMs: 300,
    save: async (p) => {
      const sent = renderedOps.current;
      try {
        const d = (await unwrap(
          api.PATCH('/api/v1/documents/{document_id}', {
            params: { path: { document_id: documentId } },
            body: { version: versionRef.current, lines: p.lines.map((l) => ({ ...l, vehicle_id: l.vehicle_id ?? undefined })) } as never,
          }),
        )) as Doc;
        versionRef.current = d.version;
        baseRef.current = replay(baseRef.current, opsRef.current.slice(0, sent));
        opsRef.current = opsRef.current.slice(sent);
        retriedRef.current = false;
        setRecovering(false);
        qc.setQueryData(qk.doc(documentId), d);
        refresh();
      } catch (e) {
        if (!isConflict(e)) throw e;
        const fresh = await qc.fetchQuery({
          queryKey: qk.doc(documentId),
          staleTime: 0,
          queryFn: () => unwrap(api.GET('/api/v1/documents/{document_id}', { params: { path: { document_id: documentId } } })) as Promise<Doc>,
        });
        versionRef.current = fresh.version;
        baseRef.current = fromDoc(fresh, baseRef.current);
        if (retriedRef.current) {
          // Conflicted again right after re-applying: show the server's copy.
          retriedRef.current = false;
          opsRef.current = [];
          adoptRef.current = true;
          setRecovering(false);
          setConflict(true);
          refresh();
        } else {
          // Re-apply what was not saved yet onto the fresh lines and save once more.
          retriedRef.current = true;
          setRecovering(true);
          refresh();
          setNonce((n) => n + 1);
        }
        throw e;
      }
    },
  });

  // Leaving the screen (the map's "back to the warehouse") must not drop a change still waiting out its pause.
  const flushRef = useRef(auto.flush);
  flushRef.current = auto.flush;
  useEffect(() => () => void flushRef.current(), []);

  // First copy of the draft: the lines, counted as saved.
  useEffect(() => {
    if (ready || !doc) return;
    baseRef.current = fromDoc(doc);
    versionRef.current = doc.version;
    refresh();
    auto.reset(payloadOf(baseRef.current));
    setReady(true);
  }, [doc, ready, refresh, auto]);

  // After a 409: save the re-applied changes (the new lines are rendered by now).
  useEffect(() => {
    if (nonce) void auto.flush();
    // Safe: this must fire once per `nonce` bump (a 409 re-apply), not whenever `auto` changes identity,
    // which would flush on every status change.
  }, [nonce]);
  // After a second 409: the server's lines count as saved.
  useEffect(() => {
    if (!adoptRef.current) return;
    adoptRef.current = false;
    auto.reset(payloadOf(linesRef.current));
  });

  const push = useCallback(
    (op: Op) => {
      opsRef.current = [...opsRef.current, op];
      refresh();
    },
    [refresh],
  );

  const uomFor = useCallback(
    (itemId: string) => {
      const units = qc.getQueryData<ItemFull>(qk.item(itemId))?.units;
      if (!units || units.some((u) => u.uom_code === 'pallet')) return 'pallet';
      return allItems?.find((i) => i.id === itemId)?.display_uom_code ?? 'pallet';
    },
    [qc, allItems],
  );

  const add = useCallback(
    (itemId: string, vehicleId: string) => {
      const hit = linesRef.current.find((l) => l.item_id === itemId && l.vehicle_id === vehicleId);
      const key = hit?.key ?? newLine().key;
      push({ t: 'add', itemId, vehicleId, uom: uomFor(itemId), key });
      return key;
    },
    [push, uomFor],
  );
  const setQty = useCallback((key: string, qty: string) => push({ t: 'qty', key, qty }), [push]);
  const remove = useCallback((key: string) => push({ t: 'remove', key }), [push]);
  const move = useCallback((key: string, vehicleId: string) => push({ t: 'move', key, vehicleId }), [push]);
  const replace = useCallback((next: PlannerLineInput[]) => push({ t: 'replace', lines: replacePlannerLines(next, false) }), [push]);

  const addTruck = useCallback(() => {}, []);
  const removeTruck = useCallback(
    (vehicleId: string, to?: string) => {
      if (!to) return;
      for (const l of linesRef.current) if (l.vehicle_id === vehicleId) push({ t: 'move', key: l.key, vehicleId: to });
    },
    [push],
  );

  const post = useCallback(async () => {
    if (!(await auto.flush())) throw new Error('save failed');
    const d = (await unwrap(
      api.POST('/api/v1/documents/{document_id}/post', { params: { path: { document_id: documentId } }, body: { version: versionRef.current } }),
    )) as Doc;
    versionRef.current = d.version;
    qc.setQueryData(qk.doc(documentId), d);
    await invalidateStock();
  }, [auto, documentId, qc, invalidateStock]);

  const approve = useCallback(async () => {
    if (!(await auto.flush())) throw new Error('save failed');
    const d = (await unwrap(
      api.POST('/api/v1/documents/{document_id}/approve', { params: { path: { document_id: documentId } }, body: { version: versionRef.current } }),
    )) as Doc;
    versionRef.current = d.version;
    qc.setQueryData(qk.doc(documentId), d);
    void qc.invalidateQueries({ queryKey: qk.docs, predicate: (q) => q.queryKey[1] === 'list' });
    toast.success('המסמך אושר וממתין לרישום');
  }, [auto, documentId, qc]);

  return { doc, lines, add, setQty, remove, move, replace, trucks: NO_TRUCKS, addTruck, removeTruck, post, needsApproval, approve, status: recovering && auto.status === 'error' ? 'saving' : auto.status, conflict };
}
