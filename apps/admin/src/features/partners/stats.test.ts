import { describe, expect, it } from 'vitest';
import type { DocSummary, Move } from '@/api/client';
import {
  activityByPartner,
  addDec,
  cadence,
  cancelledDocs,
  daysSince,
  daysText,
  dayNumber,
  fmtAgo,
  flowByItem,
  flowsByPartner,
  isDormant,
  isPositiveDec,
  negDec,
  nextOrderText,
  telHref,
  totalsByUnit,
  validEmail,
  validPhone,
  validTaxId,
  waNumber,
  whatsappHref,
} from './stats';

const NOW = Date.parse('2026-11-15T12:00:00Z');

const doc = (over: Record<string, unknown>) =>
  ({ id: 'd', kind: 'shipment', status: 'posted', partner_id: 'c1', occurred_at: '2026-11-10T10:00:00Z', ...over }) as unknown as DocSummary;

const move = (over: Record<string, unknown>) =>
  ({
    id: 'm',
    document_id: 'd',
    item_id: 'i1',
    location_from_id: 'WH',
    location_to_id: 'EXT',
    qty_base: '10',
    qty_display: '1',
    uom_code: 'carton',
    occurred_at: '2026-11-10T10:00:00Z',
    reverses_move_id: null,
    ...over,
  }) as unknown as Move;

describe('exact decimal arithmetic', () => {
  it('adds decimal strings exactly, aligning the scale', () => {
    expect(addDec('1.5', '2.25')).toBe('3.75');
    expect(addDec('0.1', '0.2')).toBe('0.3');
    expect(addDec('10', '0')).toBe('10');
    expect(addDec('-1', '0.5')).toBe('-0.5');
    expect(addDec('0', '-0')).toBe('0');
  });
  it('malformed input counts as zero', () => {
    expect(addDec('x', '2')).toBe('2');
    expect(addDec('', '')).toBe('0');
  });
  it('negDec flips a sign, and zero stays zero', () => {
    expect(negDec('5')).toBe('-5');
    expect(negDec('-5')).toBe('5');
    expect(negDec('0')).toBe('0');
  });
  it('isPositiveDec is strict', () => {
    expect(isPositiveDec('0.01')).toBe(true);
    expect(isPositiveDec('0')).toBe(false);
    expect(isPositiveDec('-1')).toBe(false);
  });
});

describe('day arithmetic (Israel time)', () => {
  it('dayNumber differs by exactly one per calendar day', () => {
    expect(dayNumber('2026-11-16T00:30:00Z') - dayNumber('2026-11-15T12:00:00Z')).toBe(1);
  });
  it('daysSince counts whole calendar days, zero for today', () => {
    expect(daysSince('2026-11-15T08:00:00Z', NOW)).toBe(0);
    expect(daysSince('2026-11-10T10:00:00Z', NOW)).toBe(5);
  });
  it('daysText pluralises Hebrew day counts', () => {
    expect(daysText(1)).toBe('יום');
    expect(daysText(2)).toBe('יומיים');
    expect(daysText(7)).toBe('7 ימים');
    expect(daysText(-3)).toBe('3 ימים');
  });
  it('fmtAgo chooses the right unit at every boundary', () => {
    const ago = (n: number) => fmtAgo(new Date(NOW - n * 86_400_000).toISOString(), NOW);
    expect(ago(0)).toBe('היום');
    expect(ago(1)).toBe('אתמול');
    expect(ago(2)).toBe('לפני יומיים');
    expect(ago(5)).toBe('לפני 5 ימים');
    expect(ago(14)).toBe('לפני שבועיים');
    expect(ago(21)).toBe('לפני 3 שבועות');
    expect(ago(60)).toBe('לפני חודשיים');
    expect(ago(120)).toBe('לפני 4 חודשים');
    expect(ago(365)).toBe('לפני שנה');
    expect(ago(730)).toBe('לפני שנתיים');
    expect(ago(1200)).toBe('לפני 3 שנים');
  });
});

describe('reversals and activity', () => {
  it('cancelledDocs returns the reversal document and the document it reversed', () => {
    const moves = [
      move({ id: 'a', document_id: 'orig' }),
      move({ id: 'b', document_id: 'rev', reverses_move_id: 'a' }),
      move({ id: 'c', document_id: 'other' }),
    ];
    expect([...cancelledDocs(moves)].sort()).toEqual(['orig', 'rev']);
  });

  it('a reversal whose original is outside the window still marks its own document', () => {
    const moves = [move({ id: 'b', document_id: 'rev', reverses_move_id: 'missing' })];
    expect([...cancelledDocs(moves)]).toEqual(['rev']);
  });

  it('activityByPartner keeps the newest delivery and counts the window, skipping cancelled and unposted', () => {
    const docs = [
      doc({ id: 'd1', occurred_at: '2026-11-10T10:00:00Z' }),
      doc({ id: 'd2', occurred_at: '2026-11-14T10:00:00Z' }),
      doc({ id: 'd3', occurred_at: '2026-08-01T10:00:00Z' }),
      doc({ id: 'void', occurred_at: '2026-11-14T11:00:00Z' }),
      doc({ id: 'draft', status: 'draft', occurred_at: '2026-11-15T09:00:00Z' }),
      doc({ id: 'nopartner', partner_id: null }),
    ];
    const map = activityByPartner(docs, new Set(['void']), 90, NOW);
    expect(map.get('c1')).toEqual({ lastAt: '2026-11-14T10:00:00Z', recent: 2 });
    expect(map.size).toBe(1);
  });

  it('isDormant flags a partner who has been quiet for the given days', () => {
    const recent = { lastAt: '2026-11-10T00:00:00Z', recent: 1 };
    const old = { lastAt: '2026-06-01T00:00:00Z', recent: 0 };
    expect(isDormant(recent, 60, NOW)).toBe(false);
    expect(isDormant(old, 60, NOW)).toBe(true);
    expect(isDormant(undefined, 60, NOW)).toBe(false);
    expect(isDormant({ lastAt: null, recent: 0 }, 60, NOW)).toBe(false);
  });
});

describe('order rhythm', () => {
  it('needs at least two distinct order days', () => {
    expect(cadence(['2026-11-01T10:00:00Z'], NOW)).toBeNull();
    expect(cadence(['2026-11-01T10:00:00Z', '2026-11-01T18:00:00Z'], NOW)).toBeNull();
  });

  it('averages the days between orders and projects the next one', () => {
    // Orders every 10 days; the next is due 31 Oct, three days after 28 Oct.
    const c = cadence(['2026-10-01T10:00:00Z', '2026-10-11T10:00:00Z', '2026-10-21T10:00:00Z'], Date.parse('2026-10-28T12:00:00Z'));
    expect(c).toEqual({ everyDays: 10, nextInDays: 3, basis: 3 });
  });

  it('a late customer is overdue (negative days)', () => {
    const c = cadence(['2026-10-01T10:00:00Z', '2026-10-11T10:00:00Z'], NOW);
    expect(c!.nextInDays).toBeLessThan(0);
    expect(nextOrderText(c!)).toMatch(/^באיחור של ~/);
  });

  it('nextOrderText reads today, tomorrow and later', () => {
    expect(nextOrderText({ everyDays: 5, nextInDays: 0, basis: 2 })).toBe('היום');
    expect(nextOrderText({ everyDays: 5, nextInDays: 1, basis: 2 })).toBe('מחר');
    expect(nextOrderText({ everyDays: 5, nextInDays: 4, basis: 2 })).toBe('בעוד ~4 ימים');
  });
});

describe('flow of items to and from a partner', () => {
  const INTERNAL = new Set(['WH']);
  const docs = new Set(['d1', 'd2']);

  it('outbound: what left the warehouse for a customer, net of reversals', () => {
    // WH2 is an internal location too, so the WH→WH2 transfer is not a delivery.
    const INT = new Set(['WH', 'WH2']);
    const moves = [
      move({ id: 'a', document_id: 'd1', item_id: 'i1', qty_base: '20', qty_display: '2', uom_code: 'carton' }),
      move({ id: 'b', document_id: 'd2', item_id: 'i1', qty_base: '5', qty_display: '5', uom_code: 'unit', occurred_at: '2026-11-12T10:00:00Z' }),
      move({ id: 'r', document_id: 'd2', item_id: 'i1', location_from_id: 'EXT', location_to_id: 'WH', qty_base: '5', qty_display: '5', uom_code: 'unit' }),
      move({ id: 'x', document_id: 'd1', item_id: 'i2', location_from_id: 'WH', location_to_id: 'WH2', qty_base: '99' }),
      move({ id: 'out', document_id: 'other', item_id: 'i3', qty_base: '7' }),
    ];
    const flows = flowByItem(moves, docs, INT, 'out');
    expect(flows).toHaveLength(1);
    // Two deliveries (d1, d2); the reversal of 5 units on d2 nets the units back to zero, which is dropped.
    expect(flows[0]).toMatchObject({ item_id: 'i1', qtyBase: '20', docs: 2 });
    expect(flows[0]!.lastAt).toBe('2026-11-12T10:00:00Z');
    expect([...flows[0]!.byUnit]).toEqual([['carton', '2']]);
  });

  it('inbound: what came from a supplier counts the receipts into the warehouse', () => {
    const moves = [move({ id: 'in', document_id: 'd1', item_id: 'i9', location_from_id: 'EXT', location_to_id: 'WH', qty_base: '300', qty_display: '12', uom_code: 'roll' })];
    const flows = flowByItem(moves, docs, INTERNAL, 'in');
    expect(flows).toEqual([
      expect.objectContaining({ item_id: 'i9', qtyBase: '300', docs: 1, byUnit: new Map([['roll', '12']]) }),
    ]);
  });

  it('items are sorted by how many documents they appear on, then by recency', () => {
    const moves = [
      move({ id: 'a', document_id: 'd1', item_id: 'one', occurred_at: '2026-11-01T00:00:00Z' }),
      move({ id: 'b', document_id: 'd1', item_id: 'two', occurred_at: '2026-11-02T00:00:00Z' }),
      move({ id: 'c', document_id: 'd2', item_id: 'two', occurred_at: '2026-11-03T00:00:00Z' }),
    ];
    expect(flowByItem(moves, docs, INTERNAL, 'out').map((f) => f.item_id)).toEqual(['two', 'one']);
  });

  it('a flow with no net quantity is dropped', () => {
    const moves = [
      move({ id: 'a', document_id: 'd1', item_id: 'z', qty_base: '5', qty_display: '5', uom_code: 'unit' }),
      move({ id: 'b', document_id: 'd1', item_id: 'z', location_from_id: 'EXT', location_to_id: 'WH', qty_base: '5', qty_display: '5', uom_code: 'unit' }),
    ];
    expect(flowByItem(moves, docs, INTERNAL, 'out')).toEqual([]);
  });

  it('flowsByPartner splits the moves by the partner of their posted document', () => {
    const ds = [
      doc({ id: 'd1', partner_id: 's1', kind: 'receipt' }),
      doc({ id: 'd2', partner_id: 's2', kind: 'receipt' }),
      doc({ id: 'd3', partner_id: 's2', kind: 'receipt', status: 'draft' }),
    ];
    const IN = { location_from_id: 'EXT', location_to_id: 'WH' };
    const moves = [
      move({ id: 'a', document_id: 'd1', item_id: 'i1', ...IN }),
      move({ id: 'b', document_id: 'd2', item_id: 'i2', ...IN }),
      move({ id: 'c', document_id: 'd2', item_id: 'i3', ...IN }),
      move({ id: 'x', document_id: 'd3', item_id: 'i4', ...IN }),
    ];
    const m = flowsByPartner(ds, moves, INTERNAL, 'in');
    expect(m.get('s1')!.map((f) => f.item_id)).toEqual(['i1']);
    expect(m.get('s2')!.map((f) => f.item_id).sort()).toEqual(['i2', 'i3']);
    expect(flowsByPartner(ds, [], INTERNAL, 'in').size).toBe(0);
  });

  it('totalsByUnit adds the quantities per unit, most-used unit first', () => {
    const flows = [
      { item_id: 'a', qtyBase: '1', byUnit: new Map([['carton', '2'], ['roll', '5']]), docs: 1, lastAt: '' },
      { item_id: 'b', qtyBase: '1', byUnit: new Map([['carton', '3']]), docs: 1, lastAt: '' },
    ];
    expect(totalsByUnit(flows)).toEqual([
      ['carton', '5'],
      ['roll', '5'],
    ]);
  });
});

describe('contact links', () => {
  it('normalises Israeli mobile and landline numbers to the 972 form', () => {
    expect(waNumber('050-123-4567')).toBe('972501234567');
    expect(waNumber('+972 50 123 4567')).toBe('972501234567');
    expect(waNumber('0097250 1234567')).toBe('972501234567');
    expect(waNumber('501234567')).toBe('972501234567');
  });
  it('keeps foreign country codes and rejects garbage', () => {
    expect(waNumber('+44 20 7946 0958')).toBe('442079460958');
    expect(waNumber('no digits here')).toBeNull();
    expect(waNumber('123')).toBeNull();
    expect(waNumber('+1 2')).toBeNull();
  });
  it('WhatsApp links only for mobiles (Israeli 05x) and any foreign number', () => {
    expect(whatsappHref('050-123-4567')).toBe('https://wa.me/972501234567');
    expect(whatsappHref('+44 20 7946 0958')).toBe('https://wa.me/442079460958');
    expect(whatsappHref('03-1234567')).toBeNull();
    expect(whatsappHref('abc')).toBeNull();
  });
  it('tel links strip everything but digits, plus and dashes', () => {
    expect(telHref('+972 (50) 123-4567')).toBe('tel:+97250123-4567');
  });
});

describe('validation', () => {
  it('an Israeli company number needs nine digits and a valid check digit', () => {
    expect(validTaxId('123456782')).toBe(true);
    expect(validTaxId('123456789')).toBe(false);
    expect(validTaxId('12345678')).toBe(false);
    expect(validTaxId('12345678a')).toBe(false);
  });
  it('phone numbers allow a leading plus, digits, spaces and dashes (7–20 characters)', () => {
    expect(validPhone('+972 50-123 4567')).toBe(true);
    expect(validPhone('123')).toBe(false);
    expect(validPhone('abc-123-4567')).toBe(false);
  });
  it('email needs something@something.something without spaces', () => {
    expect(validEmail('a@b.co')).toBe(true);
    expect(validEmail('a@b')).toBe(false);
    expect(validEmail('a b@c.d')).toBe(false);
    expect(validEmail('@b.co')).toBe(false);
  });
});
