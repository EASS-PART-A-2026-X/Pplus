import { ApiError, csrfHeaders, type Item, type Problem, type Schemas, type Supplier } from '@/api/client';
import { incQty, isPositiveQty } from './logic';

/** What the local vision model read off a delivery note (`POST /api/v1/receipts/scan`). */
export type Scanned = Schemas['ScannedReceipt'];
export type ScannedRow = Schemas['ScannedLine'];

export type MatchedRow = {
  item: Item;
  qty: string;
  /** How the row was recognised: the printed SKU, the exact name, or a close name. */
  how: 'sku' | 'name' | 'fuzzy';
  /** The row as printed, when the unit or name differs from what the form will show. */
  note: string;
};

export type ScanOutcome = {
  partner: Supplier | null;
  externalRef: string | null;
  date: string | null;
  rows: MatchedRow[];
  /** Rows that did not match any active item: kept as text for the draft's notes. */
  unmatched: ScannedRow[];
};

const strip = /[֑-ׇ"'`´׳״.,;:()[\]{}\-_/\|*#]/g;

/** Lower-case, no niqqud, quotes or punctuation, single spaces: "בע״מ" and "בע"מ" compare equal. */
export const norm = (s: string | null | undefined): string => (s ?? '').toLowerCase().replace(strip, ' ').replace(/\s+/g, ' ').trim();

const tokens = (s: string) => new Set(norm(s).split(' ').filter((t) => t.length > 1));

/** Share of tokens two strings have in common (0..1). */
function overlap(a: string, b: string): number {
  const x = tokens(a);
  const y = tokens(b);
  if (!x.size || !y.size) return 0;
  let common = 0;
  for (const t of x) if (y.has(t)) common++;
  return common / Math.max(x.size, y.size);
}

const FUZZY = 0.6;

export function matchSupplier(name: string | null, suppliers: Supplier[]): Supplier | null {
  const n = norm(name);
  if (n.length < 2) return null;
  const active = suppliers.filter((s) => s.is_active);
  const exact = active.filter((s) => norm(s.name) === n);
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) return null;
  const contained = active.filter((s) => {
    const m = norm(s.name);
    return m.length >= 3 && (m.includes(n) || n.includes(m));
  });
  if (contained.length === 1) return contained[0]!;
  const scored = active.map((s) => ({ s, score: overlap(name ?? '', s.name) })).filter((x) => x.score >= FUZZY);
  scored.sort((a, b) => b.score - a.score);
  // Two near-equal candidates are a guess: leave the choice to the user.
  if (scored.length && (scored.length === 1 || scored[0]!.score - scored[1]!.score >= 0.2)) return scored[0]!.s;
  return null;
}

export function matchItem(row: ScannedRow, items: Item[]): { item: Item; how: MatchedRow['how'] } | null {
  const active = items.filter((i) => i.is_active);
  const sku = norm(row.sku);
  if (sku) {
    const bySku = active.filter((i) => norm(i.sku) === sku || (i.barcode && norm(i.barcode) === sku));
    if (bySku.length === 1) return { item: bySku[0]!, how: 'sku' };
  }
  const name = norm(row.name);
  if (!name) return null;
  const byName = active.filter((i) => norm(i.name_he) === name || (i.name_en && norm(i.name_en) === name));
  if (byName.length === 1) return { item: byName[0]!, how: 'name' };
  if (byName.length > 1) return null;
  const scored = active
    .map((i) => ({ i, score: Math.max(overlap(row.name ?? '', i.name_he), i.name_en ? overlap(row.name ?? '', i.name_en) : 0) }))
    .filter((x) => x.score >= FUZZY);
  scored.sort((a, b) => b.score - a.score);
  if (scored.length && (scored.length === 1 || scored[0]!.score - scored[1]!.score >= 0.2)) return { item: scored[0]!.i, how: 'fuzzy' };
  return null;
}

/** Turns the model's reading into form values. Rows of the same item add up. */
export function matchScan(scan: Scanned, items: Item[], suppliers: Supplier[]): ScanOutcome {
  const rows: MatchedRow[] = [];
  const unmatched: ScannedRow[] = [];
  for (const r of scan.lines ?? []) {
    const hit = matchItem(r, items);
    if (!hit || !isPositiveQty(r.qty ?? '')) {
      if (r.sku || r.name) unmatched.push(r);
      continue;
    }
    const qty = incQty(r.qty!, '0');
    const same = rows.find((x) => x.item.id === hit.item.id);
    if (same) same.qty = incQty(same.qty, qty);
    else {
      const unit = r.uom && norm(r.uom) !== norm(hit.item.display_uom_code) ? ` ${r.uom}` : '';
      rows.push({ item: hit.item, qty, how: hit.how, note: unit ? `נסרק: ${qty}${unit}` : '' });
    }
  }
  return {
    partner: matchSupplier(scan.supplier_name ?? null, suppliers),
    externalRef: scan.external_ref ?? null,
    date: scan.document_date ?? null,
    rows,
    unmatched,
  };
}

/** One line of text per row the scan could not place, for the draft's notes. */
export const unmatchedText = (rows: ScannedRow[]): string =>
  rows.map((r) => `לא זוהה בסריקה: ${[r.sku, r.name].filter(Boolean).join(' ')} × ${r.qty ?? '?'}${r.uom ? ` ${r.uom}` : ''}`).join('\n');

const MAX_SIDE = 1600;

/** A phone photo is several MB: shrink it to a JPEG the model reads just as well (and uploads fast). */
export async function prepareImage(file: Blob): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const out = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.85));
    return out && out.size < file.size ? out : file;
  } catch {
    return file;
  }
}

/** Sends the photo as the raw body; the endpoint saves nothing, so it needs no Idempotency-Key. */
export async function scanReceiptImage(file: Blob, signal?: AbortSignal): Promise<Scanned> {
  const body = await prepareImage(file);
  const res = await fetch(`${import.meta.env.VITE_API_ORIGIN ?? ''}/api/v1/receipts/scan`, {
    method: 'POST',
    headers: { 'Content-Type': body.type || 'image/jpeg', ...csrfHeaders() },
    body,
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => null)) as Partial<Problem> | null);
  return (await res.json()) as Scanned;
}
