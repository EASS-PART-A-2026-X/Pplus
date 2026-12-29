/**
 * In-memory stand-in for the Pplus API, used only by the Playwright suite.
 *
 * It keeps state across requests (create → post → reverse works end to end), derives every
 * stock figure from the moves it records — the same "ledger is the truth" rule as the backend —
 * and speaks the backend's RFC 9457 problem+json for errors. It is seeded with a small,
 * deterministic catalog whose numbers the specs assert against.
 */

export type Unit = {
  uom_code: string;
  parent_uom_code: string | null;
  factor_to_parent: string | null;
  factor_to_base: string;
  rounding: 'none' | 'up' | 'down' | 'nearest';
  sort: number;
};

export type MItem = {
  id: string;
  sku: string;
  name_he: string;
  name_en: string | null;
  barcode: string | null;
  category_id: string;
  base_uom_code: string;
  display_uom_code: string;
  reorder_point: string;
  safety_stock: string;
  lead_time_days: number;
  is_active: boolean;
  is_published: boolean;
  published_at: string | null;
  price_tiers: { min_qty: string; uom: string; price_from: string; price_to: string | null }[];
  spec: Record<string, string | null>;
  units: Unit[];
  version: number;
  created_at: string;
  updated_at: string;
  /** Base units; changed only by posting moves. */
  on_hand: number;
  reserved: number;
};

export type MMove = {
  id: string;
  document_id: string;
  document_kind: string;
  document_number: string | null;
  item_id: string;
  line_id: string;
  location_from_id: string;
  location_to_id: string;
  lot_id: string | null;
  occurred_at: string;
  qty_base: string;
  qty_display: string;
  reason_code: string | null;
  reverses_move_id: string | null;
  uom_code: string;
  uom_factor_snapshot: string;
  user_id: string;
};

export type MLine = {
  id: string;
  item_id: string;
  line_no: number;
  qty: string;
  uom_code: string;
  note: string | null;
  expected_qty_base: string | null;
  qty_base: string | null;
  uom_factor_snapshot: string | null;
  weight_kg: string | null;
  /** The truck a shipment line travels on (fleet, F2). */
  vehicle_id?: string | null;
  /** Transfers only: where the line's stock goes from and to. */
  location_from_id?: string | null;
  location_to_id?: string | null;
  moves: MMove[];
};

export type Kind = 'receipt' | 'shipment' | 'adjustment' | 'transfer';
export type Status = 'draft' | 'approved' | 'posted' | 'cancelled';

export type MDoc = {
  id: string;
  kind: Kind;
  number: number | null;
  display_number: string | null;
  status: Status;
  external_ref: string | null;
  occurred_at: string;
  notes: string | null;
  source: string;
  ref_document_id: string | null;
  reversed_by_document_id: string | null;
  posted_at: string | null;
  posted_by: string | null;
  cancelled_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  supplier_id?: string;
  customer_id?: string;
  reason_code?: string;
  lines: MLine[];
};

export type Contact = { name: string; phone?: string | null; email?: string | null; role?: string | null; is_primary: boolean };

export type MCustomer = {
  id: string;
  name: string;
  kind: 'municipality' | 'healthcare' | 'landscaping' | 'institution' | 'other';
  payment_terms: 'immediate' | 'net30' | 'net45' | 'net60' | 'net90' | null;
  tax_id: string | null;
  contacts: Contact[];
  addresses: unknown[];
  default_quote_validity_days: number | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type MSupplier = {
  id: string;
  name: string;
  lead_time_days: number;
  contacts: Contact[];
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type Reason = { code: string; name_he: string; name_en: string | null; requires_note: boolean; is_active: boolean; sort: number };

export type Rules = {
  ai_min_confidence: string;
  allow_negative_stock: boolean;
  count_recount_threshold_pct: string;
  picking_policy: 'fifo' | 'fefo';
  quote_validity_days: number;
  reorder_policy: 'manual' | 'computed';
  require_approval_before_post: boolean;
  reservation_window_days: number;
  vat_rate: string;
  weight_tolerance_pct: string;
};

export type Audit = { id: string; entity: string; entity_id: string; action: string; at: string; diff: Record<string, unknown>; user_id: string | null; request_id: string | null };
export type Drift = { item_id: string; ledger_on_hand: string; balance_on_hand: string; location_id: string; lot_id: string };
export type Check = { id: string; run_at: string; drift_count: number; drift: Drift[]; triggered_by: 'manual' | 'scheduled' | null };

/* ── ids and dates ───────────────────────────────────────────────────── */

export const LOC = {
  main: 'loc-main',
  supplier: 'loc-supplier',
  customer: 'loc-customer',
  adjust: 'loc-adjust',
} as const;

export const CAT = { trash: 'cat-trash', vest: 'cat-vest' } as const;

const PREFIX: Record<Kind, string> = { receipt: 'RCT', shipment: 'SHP', adjustment: 'ADJ', transfer: 'TRF' };

type LineInput = {
  item_id: string;
  qty: string | number;
  uom_code: string;
  note?: string | null;
  expected_qty?: string | null;
  location_from_id?: string | null;
  location_to_id?: string | null;
  vehicle_id?: string | null;
};

/** Named ids the specs refer to. */
export const ID = {
  bag7590: 'item-bag-7590',
  bag5060: 'item-bag-5060',
  bag100: 'item-bag-100120',
  vest1: 'item-vest-1',
  vest2: 'item-vest-2',
  oldBag: 'item-old',
  plastopack: 'sup-plastopack',
  alfa: 'sup-alfa',
  holon: 'cus-holon',
  sheba: 'cus-sheba',
} as const;

const DAY = 86_400_000;
const israelDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }); // YYYY-MM-DD
export const daysAgo = (d: number, hour = 10) => {
  // The calendar day in Israel, not in UTC: from 22:00 UTC (21:00 in summer) Israel is already on
  // the next day, and a UTC day would put "today" on Israel's yesterday.
  const day = israelDay.format(Date.now() - d * DAY);
  const t = new Date(`${day}T${String(hour - 2).padStart(2, '0')}:00:00Z`); // ~10:00 Israel time, safely inside the calendar day
  // Run before 10:00 and "today 10:00" would be in the future (and "3 days ago" under 3 full days):
  // never later than exactly d days ago, on the same calendar day.
  const latest = Date.now() - d * DAY - 60_000;
  return new Date(Math.min(t.getTime(), latest)).toISOString();
};
const nowIso = () => new Date().toISOString();

const unitChain = (...steps: [string, number][]): Unit[] => {
  const out: Unit[] = [];
  let base = 1;
  steps.forEach(([code, f], i) => {
    base = i === 0 ? 1 : base * f;
    out.push({
      uom_code: code,
      parent_uom_code: i === 0 ? null : steps[i - 1]![0],
      factor_to_parent: i === 0 ? null : String(f),
      factor_to_base: String(base),
      rounding: 'none',
      sort: i,
    });
  });
  return out;
};

/* ── the database ────────────────────────────────────────────────────── */

export class Db {
  items: MItem[] = [];
  docs: MDoc[] = [];
  moves: MMove[] = [];
  customers: MCustomer[] = [];
  suppliers: MSupplier[] = [];
  reasons: Reason[] = [];
  audit: Audit[] = [];
  checks: Check[] = [];
  /** Drift the next ledger rebuild reports. */
  nextDrift: Drift[] = [];
  categories = [
    { id: CAT.trash, slug: 'trash', name_he: 'שקיות אשפה', name_en: 'Trash bags', sort: 1, created_at: daysAgo(90), updated_at: daysAgo(90) },
    { id: CAT.vest, slug: 'vest', name_he: 'שקיות גופיה', name_en: 'Vest bags', sort: 2, created_at: daysAgo(90), updated_at: daysAgo(90) },
  ];
  uoms = [
    { code: 'unit', name_he: 'יחידה', name_en: 'Unit', is_weight: false, precision: 0 },
    { code: 'roll', name_he: 'גליל', name_en: 'Roll', is_weight: false, precision: 0 },
    { code: 'carton', name_he: 'קרטון', name_en: 'Carton', is_weight: false, precision: 0 },
    { code: 'pallet', name_he: 'משטח', name_en: 'Pallet', is_weight: false, precision: 0 },
    { code: 'kg', name_he: 'ק״ג', name_en: 'kg', is_weight: true, precision: 3 },
  ];
  locations = [
    { id: LOC.main, name: 'מחסן ראשי', kind: 'internal', is_default: true, is_system: false, parent_id: null },
    { id: LOC.supplier, name: 'ספקים', kind: 'supplier', is_default: false, is_system: true, parent_id: null },
    { id: LOC.customer, name: 'לקוחות', kind: 'customer', is_default: false, is_system: true, parent_id: null },
    { id: LOC.adjust, name: 'התאמות מלאי', kind: 'adjustment', is_default: false, is_system: true, parent_id: null },
  ];
  rules: Rules = {
    ai_min_confidence: '0.85',
    allow_negative_stock: false,
    count_recount_threshold_pct: '5',
    picking_policy: 'fifo',
    quote_validity_days: 30,
    reorder_policy: 'manual',
    require_approval_before_post: false,
    reservation_window_days: 14,
    vat_rate: '18',
    weight_tolerance_pct: '2',
  };
  /** The fleet; empty unless a spec adds trucks (the shipment screens then offer them). */
  vehicles: {
    id: string;
    name: string;
    plate: string;
    kind: 'light' | 'medium' | 'heavy';
    payload_kg: string;
    cargo_length_m: string;
    cargo_width_m: string;
    cargo_height_m: string;
    driver_name: string | null;
    is_active: boolean;
    pallet_spots: number;
    created_at: string;
    updated_at: string;
  }[] = [];
  /** Which truck of which open shipment stands at which ramp (`dock_id` null: the staging lane). */
  docks: { document_id: string; vehicle_id: string; location_id: string; dock_id: string | null }[] = [];
  profile: 'basic' | 'business' | 'advanced' = 'business';
  /** `GET /tenant/profile` and `GET /me` (phase B1). */
  tenantProfile: { name_he: string; name_en: string | null; tax_id: string | null; address: string | null } = {
    name_he: 'פלסטיק פלוס',
    name_en: 'Plastic Plus',
    tax_id: null,
    address: null,
  };
  me = { id: 'user-seed', email: 'admin@pplus.local', display_name: 'Admin', role: 'admin' as const };
  /** Partner notes by `customer:<id>` / `supplier:<id>`, newest first. */
  notes: Record<string, { id: string; body: string; author_user_id: string; author_name: string; created_at: string }[]> = {};
  capabilities: string[] = ['multi_uom', 'reservations', 'photo_receiving', 'suppliers', 'computed_reorder', 'barcode'];
  version = '0.1.0-test';

  private seq = 0;
  private counters: Record<Kind, number> = { receipt: 0, shipment: 0, adjustment: 0, transfer: 0 };
  nextId(prefix: string) {
    this.seq += 1;
    return `${prefix}-${String(this.seq).padStart(4, '0')}`;
  }

  /* ── stock maths (base units) ── */

  factor(item: MItem, code: string): number {
    const u = item.units.find((x) => x.uom_code === code);
    return u ? Number(u.factor_to_base) : NaN;
  }
  isInternal(locId: string) {
    return this.locations.some((l) => l.id === locId && l.kind === 'internal');
  }

  itemSummary(it: MItem) {
    const f = this.factor(it, it.display_uom_code) || 1;
    const avail = it.on_hand - it.reserved;
    const disp = (v: number) => String(Math.round((v / f) * 1000) / 1000);
    const { on_hand: _o, reserved: _r, units: _u, ...rest } = it;
    return {
      ...rest,
      reorder_policy: 'manual',
      sector_tags: [],
      tracks_lots: false,
      stat: {
        on_hand: String(it.on_hand),
        reserved: String(it.reserved),
        available: String(avail),
        on_hand_display: disp(it.on_hand),
        reserved_display: disp(it.reserved),
        available_display: disp(avail),
        display_uom_code: it.display_uom_code,
        low_since: avail < Number(it.reorder_point) ? daysAgo(2) : null,
      },
    };
  }
  itemFull(it: MItem) {
    return { ...this.itemSummary(it), units: it.units };
  }

  docSummary(d: MDoc) {
    return {
      id: d.id,
      kind: d.kind,
      number: d.number,
      display_number: d.display_number,
      status: d.status,
      external_ref: d.external_ref,
      occurred_at: d.occurred_at,
      partner_id: d.supplier_id ?? d.customer_id ?? null,
      line_count: d.lines.length,
      version: d.version,
    };
  }

  /* ── seeding helpers that go through the same paths as the API ── */

  addItem(p: Partial<MItem> & Pick<MItem, 'id' | 'sku' | 'name_he' | 'category_id' | 'units' | 'display_uom_code' | 'reorder_point'>): MItem {
    const it: MItem = {
      name_en: null,
      barcode: null,
      base_uom_code: p.units[0]!.uom_code,
      safety_stock: '0',
      lead_time_days: 0,
      is_active: true,
      is_published: false,
      published_at: null,
      price_tiers: [],
      spec: {},
      version: 1,
      created_at: daysAgo(60),
      updated_at: daysAgo(60),
      on_hand: 0,
      reserved: 0,
      ...p,
    };
    this.items.push(it);
    return it;
  }

  draft(kind: Kind, p: { partner?: string; reason?: string; external_ref?: string | null; notes?: string | null; occurred_at?: string; lines: LineInput[] }): MDoc {
    const at = p.occurred_at ?? nowIso();
    const d: MDoc = {
      id: this.nextId(`doc-${kind}`),
      kind,
      number: null,
      display_number: null,
      status: 'draft',
      external_ref: p.external_ref ?? null,
      occurred_at: at,
      notes: p.notes ?? null,
      source: 'manual',
      ref_document_id: null,
      reversed_by_document_id: null,
      posted_at: null,
      posted_by: null,
      cancelled_at: null,
      version: 1,
      created_at: at,
      updated_at: at,
      ...(kind === 'receipt'
        ? { supplier_id: p.partner }
        : kind === 'shipment'
          ? { customer_id: p.partner }
          : kind === 'adjustment'
            ? { reason_code: p.reason }
            : {}),
      lines: [],
    };
    this.setLines(d, p.lines);
    this.docs.push(d);
    return d;
  }

  setLines(d: MDoc, lines: LineInput[]) {
    d.lines = lines.map((l, i) => {
      const it = this.items.find((x) => x.id === l.item_id);
      const f = it ? this.factor(it, l.uom_code) : NaN;
      return {
        id: this.nextId('line'),
        item_id: l.item_id,
        line_no: i + 1,
        qty: String(l.qty),
        uom_code: l.uom_code,
        note: l.note ?? null,
        expected_qty_base: l.expected_qty ? String(Number(l.expected_qty) * f) : null,
        qty_base: null,
        uom_factor_snapshot: null,
        weight_kg: null,
        ...(l.vehicle_id ? { vehicle_id: l.vehicle_id } : {}),
        location_from_id: l.location_from_id ?? null,
        location_to_id: l.location_to_id ?? null,
        moves: [],
      };
    });
  }

  /** draft|approved → cancelled; nothing moves. */
  cancel(d: MDoc) {
    d.status = 'cancelled';
    d.cancelled_at = nowIso();
    d.version += 1;
    d.updated_at = d.cancelled_at;
  }

  /** Signed base delta a line applies to its item's on-hand. */
  lineDelta(d: MDoc, l: MLine): number {
    const it = this.items.find((x) => x.id === l.item_id)!;
    const base = Math.abs(Number(l.qty)) * this.factor(it, l.uom_code);
    if (d.kind === 'receipt') return base;
    if (d.kind === 'shipment') return -base;
    if (d.kind === 'transfer') return 0;
    return Number(l.qty) < 0 ? -base : base;
  }

  /** Returns the first line that would go negative, or null. */
  negativeLine(d: MDoc): { item_id: string; resulting: number } | null {
    if (this.rules.allow_negative_stock) return null;
    const running = new Map<string, number>();
    for (const l of d.lines) {
      const it = this.items.find((x) => x.id === l.item_id)!;
      const cur = running.get(it.id) ?? it.on_hand;
      const next = cur + this.lineDelta(d, l);
      if (next < 0) return { item_id: it.id, resulting: next };
      running.set(it.id, next);
    }
    return null;
  }

  post(d: MDoc, at?: string) {
    const kind = d.kind;
    this.counters[kind] += 1;
    d.number = this.counters[kind];
    d.display_number = `${PREFIX[kind]}-${String(d.number).padStart(6, '0')}`;
    d.status = 'posted';
    d.posted_at = at ?? nowIso();
    d.posted_by = 'user-seed';
    d.version += 1;
    d.updated_at = d.posted_at;
    for (const l of d.lines) {
      const it = this.items.find((x) => x.id === l.item_id)!;
      const f = this.factor(it, l.uom_code);
      const delta = this.lineDelta(d, l);
      const into = delta > 0;
      const external = kind === 'receipt' ? LOC.supplier : kind === 'shipment' ? LOC.customer : LOC.adjust;
      const route =
        kind === 'transfer'
          ? { from: l.location_from_id ?? LOC.main, to: l.location_to_id ?? LOC.main }
          : { from: into ? external : LOC.main, to: into ? LOC.main : external };
      const m: MMove = {
        id: this.nextId('move'),
        document_id: d.id,
        document_kind: kind,
        document_number: d.display_number,
        item_id: it.id,
        line_id: l.id,
        location_from_id: route.from,
        location_to_id: route.to,
        lot_id: null,
        occurred_at: d.occurred_at,
        qty_base: String(kind === 'transfer' ? Math.abs(Number(l.qty)) * f : Math.abs(delta)),
        qty_display: String(Math.abs(Number(l.qty))),
        reason_code: d.reason_code ?? null,
        reverses_move_id: null,
        uom_code: l.uom_code,
        uom_factor_snapshot: String(f),
        user_id: 'user-seed',
      };
      l.qty_base = String(delta);
      l.uom_factor_snapshot = String(f);
      l.moves = [m];
      this.moves.push(m);
      it.on_hand += delta;
    }
  }

  reverse(orig: MDoc, at?: string): MDoc {
    const when = at ?? nowIso();
    const r: MDoc = {
      ...orig,
      id: this.nextId(`doc-${orig.kind}`),
      number: null,
      display_number: null,
      status: 'draft',
      source: 'reversal',
      ref_document_id: orig.id,
      reversed_by_document_id: null,
      occurred_at: when,
      created_at: when,
      updated_at: when,
      version: 1,
      lines: [],
    };
    this.counters[orig.kind] += 1;
    r.number = this.counters[orig.kind];
    r.display_number = `${PREFIX[orig.kind]}-${String(r.number).padStart(6, '0')}`;
    r.status = 'posted';
    r.posted_at = when;
    r.posted_by = 'user-seed';
    r.lines = orig.lines.map((l) => {
      const om = l.moves[0]!;
      const it = this.items.find((x) => x.id === l.item_id)!;
      const delta = -Number(l.qty_base);
      const lineId = this.nextId('line');
      const m: MMove = {
        ...om,
        id: this.nextId('move'),
        document_id: r.id,
        document_number: r.display_number,
        line_id: lineId,
        location_from_id: om.location_to_id,
        location_to_id: om.location_from_id,
        occurred_at: when,
        reverses_move_id: om.id,
      };
      this.moves.push(m);
      it.on_hand += delta;
      return { ...l, id: lineId, qty_base: String(delta), moves: [m] };
    });
    orig.reversed_by_document_id = r.id;
    orig.version += 1;
    this.docs.push(r);
    return r;
  }
}

/** The seed every spec starts from. Balances below are what the assertions rely on. */
export function seed(): Db {
  const db = new Db();

  db.suppliers.push(
    { id: ID.plastopack, name: 'פלסטופק', lead_time_days: 7, contacts: [{ name: 'דנה כהן', phone: '03-5551234', email: 'dana@plastopack.example', role: 'מכירות', is_primary: true }], is_active: true, created_at: daysAgo(90), updated_at: daysAgo(90) },
    { id: ID.alfa, name: 'אלפא פלסט', lead_time_days: 14, contacts: [], is_active: true, created_at: daysAgo(90), updated_at: daysAgo(90) },
  );
  db.customers.push(
    { id: ID.holon, name: 'עיריית חולון', kind: 'municipality', payment_terms: 'net60', tax_id: '500000005', contacts: [{ name: 'מחלקת רכש', phone: '03-5027777', email: 'rechesh@holon.example', is_primary: true }], addresses: [], default_quote_validity_days: null, is_active: true, created_at: daysAgo(90), updated_at: daysAgo(90) },
    { id: ID.sheba, name: 'מרכז רפואי שיבא', kind: 'healthcare', payment_terms: 'net90', tax_id: null, contacts: [], addresses: [], default_quote_validity_days: null, is_active: true, created_at: daysAgo(90), updated_at: daysAgo(90) },
  );
  db.reasons.push(
    { code: 'damage', name_he: 'פחת או נזק', name_en: 'Damage', requires_note: false, is_active: true, sort: 1 },
    { code: 'count_error', name_he: 'טעות ספירה', name_en: 'Count error', requires_note: false, is_active: true, sort: 2 },
    { code: 'other', name_he: 'אחר', name_en: 'Other', requires_note: true, is_active: true, sort: 3 },
    { code: 'legacy', name_he: 'ישנה', name_en: null, requires_note: false, is_active: false, sort: 4 },
  );

  // unit → roll ×25 → carton ×10: a carton is 250 units. Display in cartons.
  db.addItem({
    id: ID.bag7590,
    sku: 'BAG-75x90-28-LD',
    name_he: 'שקית אשפה 75×90 ס״מ, 28 מיקרון, LD שחורה',
    name_en: 'Trash bag 75x90',
    barcode: '7290000000017',
    category_id: CAT.trash,
    units: unitChain(['unit', 1], ['roll', 25], ['carton', 10]),
    display_uom_code: 'carton',
    reorder_point: '2500',
    safety_stock: '500',
    lead_time_days: 7,
    is_published: true,
    published_at: daysAgo(30),
    price_tiers: [{ min_qty: '10', uom: 'carton', price_from: '120', price_to: '140' }],
    spec: { size_w_cm: '75', size_h_cm: '90', micron: '28', material: 'LDPE', color: 'שחור', volume_l: null, recycled_pct: null },
  });
  // unit → roll ×20, display in rolls; ends below the reorder point.
  db.addItem({
    id: ID.bag5060,
    sku: 'BAG-50x60-18',
    name_he: 'שקית אשפה 50×60 ס״מ, 18 מיקרון',
    barcode: '7290000000024',
    category_id: CAT.trash,
    units: unitChain(['unit', 1], ['roll', 20]),
    display_uom_code: 'roll',
    reorder_point: '2000',
    lead_time_days: 10,
    spec: { size_w_cm: '50', size_h_cm: '60', micron: '18' },
  });
  // Single unit; ends at zero.
  db.addItem({
    id: ID.bag100,
    sku: 'BAG-100x120-40',
    name_he: 'שקית אשפה 100×120 ס״מ, 40 מיקרון',
    category_id: CAT.trash,
    units: unitChain(['unit', 1]),
    display_uom_code: 'unit',
    reorder_point: '100',
    spec: { size_w_cm: '100', size_h_cm: '120', micron: '40' },
  });
  // Nine vest bags so the Today stock table has more than ten active rows.
  for (let i = 1; i <= 9; i++) {
    db.addItem({
      id: i <= 2 ? (i === 1 ? ID.vest1 : ID.vest2) : `item-vest-${i}`,
      sku: `VEST-${i}`,
      name_he: `שקית גופיה מספר ${i}`,
      category_id: CAT.vest,
      units: unitChain(['unit', 1]),
      display_uom_code: 'unit',
      reorder_point: '100',
    });
  }
  db.addItem({
    id: ID.oldBag,
    sku: 'OLD-1',
    name_he: 'שקית ישנה',
    category_id: CAT.vest,
    units: unitChain(['unit', 1]),
    display_uom_code: 'unit',
    reorder_point: '0',
    is_active: false,
  });

  // History, posted through the same code path as the API.
  const r1 = db.draft('receipt', {
    partner: ID.plastopack,
    external_ref: 'DN-1001',
    occurred_at: daysAgo(25),
    lines: [
      { item_id: ID.bag7590, qty: 40, uom_code: 'carton' },
      { item_id: ID.bag5060, qty: 75, uom_code: 'roll' },
      { item_id: ID.bag100, qty: 200, uom_code: 'unit' },
      ...Array.from({ length: 9 }, (_, i) => ({ item_id: i === 0 ? ID.vest1 : i === 1 ? ID.vest2 : `item-vest-${i + 1}`, qty: 1000, uom_code: 'unit' })),
    ],
  });
  db.post(r1, daysAgo(25));
  const s1 = db.draft('shipment', {
    partner: ID.holon,
    external_ref: 'PO-501',
    occurred_at: daysAgo(10),
    lines: [
      { item_id: ID.bag7590, qty: 6, uom_code: 'carton' },
      { item_id: ID.bag5060, qty: 25, uom_code: 'roll' },
      { item_id: ID.bag100, qty: 200, uom_code: 'unit' },
    ],
  });
  db.post(s1, daysAgo(10));
  const a1 = db.draft('adjustment', { reason: 'damage', occurred_at: daysAgo(5), notes: 'נקרע במחסן', lines: [{ item_id: ID.vest1, qty: -10, uom_code: 'unit' }] });
  db.post(a1, daysAgo(5));
  const s2 = db.draft('shipment', { partner: ID.sheba, occurred_at: daysAgo(3), lines: [{ item_id: ID.bag7590, qty: 4, uom_code: 'carton' }] });
  db.post(s2, daysAgo(3));
  const r2 = db.draft('receipt', { partner: ID.alfa, external_ref: 'DN-2002', occurred_at: daysAgo(2), lines: [{ item_id: ID.vest2, qty: 100, uom_code: 'unit' }] });
  db.post(r2, daysAgo(2));
  db.reverse(r2, daysAgo(1));

  // Two open drafts for the queue.
  db.draft('receipt', { partner: ID.plastopack, external_ref: 'DN-4471', occurred_at: daysAgo(0, 8), lines: [{ item_id: ID.bag5060, qty: 50, uom_code: 'roll' }] });
  db.draft('shipment', { partner: ID.holon, occurred_at: daysAgo(0, 9), lines: [{ item_id: ID.bag7590, qty: 2, uom_code: 'carton' }] });

  db.audit.push(
    { id: 'aud-1', entity: 'item', entity_id: ID.bag7590, action: 'update', at: daysAgo(20), diff: { reorder_point: { from: '2000', to: '2500' } }, user_id: 'user-seed', request_id: null },
    { id: 'aud-2', entity: 'item', entity_id: ID.bag7590, action: 'create', at: daysAgo(60), diff: { sku: { from: null, to: 'BAG-75x90-28-LD' }, is_published: { from: null, to: false } }, user_id: 'user-seed', request_id: null },
  );
  return db;
}

/*
 * Balances after the seed (base units / display units):
 *   bag-7590  10000 − 1500 − 1000 = 7500 = 30 cartons     reorder 2500 = 10 cartons  → ok
 *   bag-5060   1500 −  500        = 1000 = 50 rolls       reorder 2000 = 100 rolls   → low
 *   bag-100     200 −  200        =    0 units            reorder 100                → out
 *   vest-1     1000 −   10        =  990                  vest-2: 1000 (+100 reversed)
 * Documents: RCT-000001, SHP-000001, ADJ-000001, SHP-000002, RCT-000002 (reversed by RCT-000003),
 *            plus a receipt draft (DN-4471) and a shipment draft.
 */
