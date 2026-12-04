import { useMemo, useState, useEffect } from 'react';
import type { DocKind } from '@/api/client';
import { useAutosave } from '@/lib/forms';
import type { Line } from './lines';
import { incQty, isPositiveQty } from './logic';

/** `from` / `to`: a transfer's source and destination locations (applied to every line). */
export type Head = { partner: string; external_ref: string; date: string; notes: string; reason: string; from: string; to: string };
export const hasPartnerKind = (kind: DocKind) => kind === 'receipt' || kind === 'shipment';

/** What autosave compares and sends: only complete lines, and the date only when it was changed. */
export type Payload = {
  partner: string;
  reason: string;
  from: string;
  to: string;
  external_ref: string;
  notes: string;
  date: string | null;
  lines: { item_id: string; qty: string; uom_code: string; note: string | null; expected: string | null; vehicle_id: string | null; from: string | null; to: string | null }[];
};

export const EMPTY_PAYLOAD: Payload = { partner: '\u0000', reason: '', from: '', to: '', external_ref: '', notes: '', date: null, lines: [] };

export function payloadOf(kind: DocKind, head: Head, lines: Line[], baseDate: string): Payload {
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


/**
 * The editor's autosave (EDT-2): derives the payload (complete lines only, the date only when changed) and
 * wires it to the shared autosave. A new document's first value counts as unsaved (a copied or prefilled
 * draft still has to be created), so the value is held back until the first commit when nothing is saved yet.
 */
export function useDocumentAutosave(o: {
  kind: DocKind;
  head: Head;
  lines: Line[];
  baseDate: string;
  /** The document already exists on the server. */
  isSaved: boolean;
  /** The header has what a create needs (partner, reason, route). */
  headReady: boolean;
  enabled: boolean;
  save: (p: Payload) => Promise<void>;
}) {
  const { kind, head, lines, baseDate } = o;
  const payload = useMemo(() => payloadOf(kind, head, lines, baseDate), [kind, head, lines, baseDate]);
  const creatable = o.headReady && payload.lines.length > 0;
  const [armed, setArmed] = useState(o.isSaved);
  useEffect(() => setArmed(true), []);
  const auto = useAutosave<Payload>({ value: armed ? payload : EMPTY_PAYLOAD, enabled: o.enabled && creatable, save: o.save });
  return { auto, payload, creatable };
}
