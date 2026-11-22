import { expect, test } from '@playwright/test';
import type { DocSummary, Move } from '@/api/client';
import {
  activityByPartner,
  addDec,
  cadence,
  cancelledDocs,
  daysText,
  flowByItem,
  fmtAgo,
  isDormant,
  nextOrderText,
  totalsByUnit,
  validEmail,
  validPhone,
  validTaxId,
  waNumber,
  whatsappHref,
} from '@/features/partners/stats';

const DAY = 86_400_000;
const NOW = new Date('2026-11-21T10:00:00Z');
const ago = (d: number) => new Date(NOW.getTime() - d * DAY).toISOString();

const doc = (id: string, partner: string, days: number, status: DocSummary['status'] = 'posted'): DocSummary => ({
  id,
  kind: 'shipment',
  number: 1,
  display_number: id,
  status,
  external_ref: null,
  occurred_at: ago(days),
  partner_id: partner,
  line_count: 1,
  version: 1,
});

const move = (p: Partial<Move> & Pick<Move, 'id' | 'document_id' | 'item_id'>): Move => ({
  document_kind: 'shipment',
  document_number: null,
  line_id: 'l',
  location_from_id: 'main',
  location_to_id: 'customer',
  lot_id: null,
  occurred_at: ago(1),
  qty_base: '250',
  qty_display: '1',
  reason_code: null,
  reverses_move_id: null,
  uom_code: 'carton',
  uom_factor_snapshot: '250',
  user_id: 'u',
  ...p,
});

test('addDec is exact', () => {
  expect(addDec('0.1', '0.2')).toBe('0.3');
  expect(addDec('1.5', '-1.5')).toBe('0');
  expect(addDec('10', '-12.25')).toBe('-2.25');
  expect(addDec('999999999999.999', '0.001')).toBe('1000000000000');
});

test('fmtAgo speaks Hebrew in calendar days', () => {
  expect(fmtAgo(ago(0), NOW)).toBe('היום');
  expect(fmtAgo(ago(1), NOW)).toBe('אתמול');
  expect(fmtAgo(ago(2), NOW)).toBe('לפני יומיים');
  expect(fmtAgo(ago(3), NOW)).toBe('לפני 3 ימים');
  expect(fmtAgo(ago(14), NOW)).toBe('לפני שבועיים');
  expect(fmtAgo(ago(21), NOW)).toBe('לפני 3 שבועות');
  expect(fmtAgo(ago(60), NOW)).toBe('לפני חודשיים');
  expect(fmtAgo(ago(400), NOW)).toBe('לפני שנה');
  expect(daysText(1)).toBe('יום');
  expect(daysText(-2)).toBe('יומיים');
});

test('cadence: average interval and when the next order is due', () => {
  expect(cadence([ago(10)], NOW)).toBeNull();
  const c = cadence([ago(40), ago(25), ago(10), ago(10)], NOW)!;
  expect(c).toEqual({ everyDays: 15, nextInDays: 5, basis: 3 });
  expect(nextOrderText(c)).toBe('בעוד ~5 ימים');
  expect(nextOrderText({ ...c, nextInDays: -3 })).toBe('באיחור של ~3 ימים');
  expect(nextOrderText({ ...c, nextInDays: 1 })).toBe('מחר');
  expect(nextOrderText({ ...c, nextInDays: 0 })).toBe('היום');
});

test('activity skips drafts and reversed documents; dormant after 60 days', () => {
  const docs = [doc('a', 'p1', 5), doc('b', 'p1', 100), doc('c', 'p1', 1, 'draft'), doc('d', 'p2', 70), doc('e', 'p2', 2)];
  const moves = [move({ id: 'm1', document_id: 'd', item_id: 'i' }), move({ id: 'm2', document_id: 'e', item_id: 'i', reverses_move_id: 'm1' })];
  const skip = cancelledDocs(moves);
  expect([...skip].sort()).toEqual(['d', 'e']);
  const act = activityByPartner(docs, skip, 90, NOW);
  expect(act.get('p1')).toEqual({ lastAt: ago(5), recent: 1 });
  expect(act.get('p2')).toBeUndefined();
  expect(isDormant(act.get('p1'), 60, NOW)).toBe(false);
  expect(isDormant({ lastAt: ago(61), recent: 1 }, 60, NOW)).toBe(true);
  expect(isDormant(undefined, 60, NOW)).toBe(false);
});

test('flowByItem nets reversals and keeps units apart', () => {
  const internal = new Set(['main']);
  const moves = [
    move({ id: '1', document_id: 'a', item_id: 'bag', qty_base: '1500', qty_display: '6' }),
    move({ id: '2', document_id: 'b', item_id: 'bag', qty_base: '250', qty_display: '1' }),
    move({ id: '3', document_id: 'a', item_id: 'roll', qty_base: '500', qty_display: '25', uom_code: 'roll' }),
    // reversal of doc b: back into the warehouse
    move({ id: '4', document_id: 'r', item_id: 'bag', qty_base: '250', qty_display: '1', location_from_id: 'customer', location_to_id: 'main' }),
    move({ id: '5', document_id: 'other', item_id: 'bag' }),
  ];
  const flows = flowByItem(moves, new Set(['a', 'b', 'r']), internal, 'out');
  expect(flows.map((f) => [f.item_id, f.qtyBase, [...f.byUnit], f.docs])).toEqual([
    ['bag', '1500', [['carton', '6']], 2],
    ['roll', '500', [['roll', '25']], 1],
  ]);
  expect(totalsByUnit(flows)).toEqual([
    ['carton', '6'],
    ['roll', '25'],
  ]);
});

test('WhatsApp numbers: Israeli numbers become 972, landlines get none', () => {
  expect(waNumber('050-1234567')).toBe('972501234567');
  expect(waNumber('+972 50-123-4567')).toBe('972501234567');
  expect(waNumber('+972 050-123-4567')).toBe('972501234567');
  expect(waNumber('00972501234567')).toBe('972501234567');
  expect(waNumber('501234567')).toBe('972501234567');
  expect(waNumber('+44 20 7946 0958')).toBe('442079460958');
  expect(waNumber('1234')).toBeNull();
  expect(whatsappHref('052-7654321')).toBe('https://wa.me/972527654321');
  expect(whatsappHref('03-5027777')).toBeNull();
});

test('form validators', () => {
  expect(validTaxId('500000005')).toBe(true);
  expect(validTaxId('123456789')).toBe(false);
  expect(validTaxId('12345')).toBe(false);
  expect(validPhone('03-5027777')).toBe(true);
  expect(validPhone('abc')).toBe(false);
  expect(validEmail('a@b.co')).toBe(true);
  expect(validEmail('a@b')).toBe(false);
});
