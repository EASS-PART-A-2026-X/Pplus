#!/usr/bin/env node
// Demo activity for the management UI: ~60 days of receipts, shipments and adjustments,
// written through the public API only (the ledger is never touched directly).
//
//   node scripts/demo-activity.mjs [--api http://localhost:8005/api/v1] [--days 60] [--seed 7]
//
// Run it once on a freshly seeded database (`make seed`). It is not idempotent: a second run
// adds a second history on top of the first. Quantities are simulated client-side so no
// shipment ever drives stock negative; a few items are deliberately left below their reorder
// point, and two drafts are left open so the Today queue has work in it.

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, all) => {
    if (cur.startsWith('--')) acc.push([cur.slice(2), all[i + 1]]);
    return acc;
  }, []),
);
const API = args.api ?? process.env.PPLUS_API ?? 'http://localhost:8005/api/v1';
const DAYS = Number(args.days ?? 60);
let seed = Number(args.seed ?? 7);
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const between = (a, b) => a + Math.floor(rand() * (b - a + 1));

async function call(method, path, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (method !== 'GET' && method !== 'DELETE') headers['Idempotency-Key'] = crypto.randomUUID();
  const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${json?.code ?? ''} ${json?.detail ?? text}`);
  return json;
}
const list = async (path) => (await call('GET', path)).items;

async function ensureCustomers() {
  const wanted = [
    { name: 'עיריית בת ים', kind: 'municipality', payment_terms: 'net60', tax_id: '500200861' },
    { name: 'עיריית רמת גן', kind: 'municipality', payment_terms: 'net60' },
    { name: 'המרכז הרפואי שיבא', kind: 'healthcare', payment_terms: 'net45' },
    { name: 'גנים ונוף בע״מ', kind: 'landscaping', payment_terms: 'net30' },
    { name: 'מכללת אפקה', kind: 'institution', payment_terms: 'net30' },
  ];
  const existing = new Set((await list('/customers?limit=200')).map((c) => c.name));
  for (const c of wanted) {
    if (!existing.has(c.name)) {
      try {
        await call('POST', '/customers', { ...c, contacts: [{ name: 'מחלקת רכש', is_primary: true }] });
      } catch {
        await call('POST', '/customers', { name: c.name, kind: c.kind, payment_terms: c.payment_terms });
      }
    }
  }
  return list('/customers?limit=200');
}

async function ensureSuppliers() {
  const wanted = [
    { name: 'פולירול תעשיות', lead_time_days: 10 },
    { name: 'אקו-פק', lead_time_days: 14 },
  ];
  const existing = new Set((await list('/suppliers?limit=200')).map((s) => s.name));
  for (const s of wanted) if (!existing.has(s.name)) await call('POST', '/suppliers', s);
  return list('/suppliers?limit=200');
}

function atTime(day, hour) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - day);
  d.setUTCHours(hour - 2, between(0, 59), 0, 0); // Israel is UTC+2 in November
  return d;
}

async function postDoc(kind, body) {
  const draft = await call('POST', `/${kind}`, body);
  await call('POST', `/documents/${draft.id}/post`, { version: draft.version });
  return draft;
}

async function main() {
  console.log(`demo-activity: ${API}, ${DAYS} days`);
  const customers = await ensureCustomers();
  const suppliers = await ensureSuppliers();
  const items = await list('/items?limit=200');
  const units = Object.fromEntries(
    await Promise.all(items.map(async (it) => [it.id, (await call('GET', `/items/${it.id}/units`)) ?? []])),
  );
  const factor = (it, code) => {
    const nodes = Array.isArray(units[it.id]) ? units[it.id] : units[it.id]?.units ?? [];
    const n = nodes.find((u) => u.uom_code === code);
    return n ? Number(n.factor_to_base) : 1;
  };
  // The seed posts its opening balance "now"; history written before it would run negative.
  // Move the opening to the start of the history: post the same lines backdated, then reverse
  // the seed document (the ledger keeps both, linked, as it should).
  const seedDoc = (await list('/documents?kind=adjustment&status=posted&limit=200')).find((d) => d.display_number === 'ADJ-000001');
  if (seedDoc) {
    const full = await call('GET', `/documents/${seedDoc.id}`);
    if (!full.reversed_by_document_id) {
      await postDoc('adjustments', {
        reason_code: full.reason_code,
        notes: 'יתרת פתיחה',
        occurred_at: atTime(DAYS + 1, 7).toISOString(),
        lines: full.lines.map((l) => ({ item_id: l.item_id, qty: l.qty, uom_code: l.uom_code })),
      });
      await call('POST', `/documents/${seedDoc.id}/reverse`);
    }
  }
  // Simulated on-hand in display units, starting from today's balance minus what we'll add.
  const stock = Object.fromEntries(items.map((it) => [it.id, Number(it.stat.on_hand_display)]));
  const reorder = Object.fromEntries(
    items.map((it) => [it.id, Number(it.reorder_point) / factor(it, it.display_uom_code)]),
  );
  // Busy sellers get shipped more often.
  const weights = items.map((it) => (it.sku.startsWith('BAG-75') || it.sku.startsWith('DOG-20') ? 4 : it.sku.startsWith('BAG') ? 2 : 1));
  const weighted = items.flatMap((it, i) => Array(weights[i]).fill(it));
  // Items that should end the run low (the Today queue needs something to show).
  const endLow = new Set(items.filter((it) => /BAG-90x110|DOG-22x33|STR-50/.test(it.sku)).map((it) => it.id));
  let posted = 0;

  for (let day = DAYS; day >= 1; day--) {
    const dow = atTime(day, 9).getUTCDay(); // 5 = Fri, 6 = Sat
    if (dow === 5 || dow === 6) continue;

    // Receipts: restock anything that fell under 1.3× its reorder point, mostly on Sun/Tue.
    if (dow === 0 || dow === 2) {
      const toRestock = items.filter(
        (it) => stock[it.id] < reorder[it.id] * 1.3 && !(endLow.has(it.id) && day < 12),
      );
      if (toRestock.length) {
        const supplier = pick(suppliers);
        const lines = toRestock.slice(0, 5).map((it) => {
          const qty = Math.max(Math.ceil(reorder[it.id] * 1.6), 4);
          stock[it.id] += qty;
          return { item_id: it.id, qty: String(qty), uom_code: it.display_uom_code, expected_qty: String(qty) };
        });
        await postDoc('receipts', {
          supplier_id: supplier.id,
          external_ref: `DN-${48000 + DAYS * 3 - day * 2 + between(0, 1)}`,
          occurred_at: atTime(day, 8).toISOString(),
          lines,
        });
        posted++;
      }
    }

    // Shipments: 1–3 per business day.
    for (let s = 0, n = between(1, 3); s < n; s++) {
      const customer = pick(customers);
      const chosen = new Map();
      for (let k = 0, m = between(1, 3); k < m; k++) {
        const it = pick(weighted);
        const want = it.display_uom_code === 'unit' ? between(2, 6) : between(2, 8);
        const left = stock[it.id] - (chosen.get(it.id) ?? 0);
        const qty = Math.min(want, Math.floor(left - (endLow.has(it.id) ? 0 : reorder[it.id] * 0.5)));
        if (qty > 0) chosen.set(it.id, (chosen.get(it.id) ?? 0) + qty);
      }
      if (!chosen.size) continue;
      const lines = [...chosen].map(([id, qty]) => {
        stock[id] -= qty;
        const it = items.find((x) => x.id === id);
        return { item_id: id, qty: String(qty), uom_code: it.display_uom_code };
      });
      await postDoc('shipments', {
        customer_id: customer.id,
        external_ref: `PO-${between(2026100, 2026999)}`,
        occurred_at: atTime(day, between(10, 15)).toISOString(),
        lines,
      });
      posted++;
    }

    // Now and then: a torn carton or a small count correction.
    if (rand() < 0.12) {
      const it = pick(items.filter((x) => stock[x.id] > 2));
      stock[it.id] -= 1;
      await postDoc('adjustments', {
        reason_code: pick(['damage', 'shrinkage', 'count_error']),
        notes: 'קרטון קרוע בפריקה',
        occurred_at: atTime(day, 16).toISOString(),
        lines: [{ item_id: it.id, qty: '-1', uom_code: it.display_uom_code }],
      });
      posted++;
    }
  }

  // A mistaken shipment, reversed: shows a reversal pair in the ledger.
  const victim = items.find((it) => stock[it.id] > 5);
  if (victim) {
    const wrong = await postDoc('shipments', {
      customer_id: customers[0].id,
      notes: 'נרשם בטעות על הלקוח הלא נכון',
      occurred_at: atTime(2, 11).toISOString(),
      lines: [{ item_id: victim.id, qty: '2', uom_code: victim.display_uom_code }],
    });
    await call('POST', `/documents/${wrong.id}/reverse`);
    posted += 2;
  }

  // Open drafts for the Today queue.
  const lowItems = items.filter((it) => endLow.has(it.id));
  await call('POST', '/receipts', {
    supplier_id: suppliers[0].id,
    external_ref: 'DN-48812',
    notes: 'הגיע בבוקר, טרם נספר',
    lines: lowItems.map((it) => ({
      item_id: it.id,
      qty: String(Math.ceil(reorder[it.id] * 1.5)),
      uom_code: it.display_uom_code,
      expected_qty: String(Math.ceil(reorder[it.id] * 1.5)),
    })),
  });
  const holon = customers.find((c) => c.name.includes('חולון')) ?? customers[0];
  const bestSeller = items.find((it) => it.sku === 'BAG-75x90-28-LD') ?? items[0];
  await call('POST', '/shipments', {
    customer_id: holon.id,
    external_ref: 'PO-2026-4471',
    notes: 'לאספקה עד יום ה׳',
    lines: [{ item_id: bestSeller.id, qty: '8', uom_code: bestSeller.display_uom_code }],
  });

  console.log(`demo-activity: posted ${posted} documents, left 2 drafts open`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
