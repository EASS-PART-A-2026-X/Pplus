import { describe, expect, it } from 'vitest';
import type { Item, Supplier } from '@/api/client';
import { matchItem, matchScan, matchSupplier, norm, unmatchedText, type Scanned } from './receipt-scan';

const item = (id: string, sku: string, name_he: string, extra: Partial<Item> = {}) =>
  ({ id, sku, name_he, name_en: null, barcode: null, is_active: true, display_uom_code: 'carton', ...extra }) as Item;
const sup = (id: string, name: string, is_active = true) => ({ id, name, is_active }) as Supplier;

const ITEMS = [
  item('i1', 'PB-100', 'שקית ניילון שקופה 30x40'),
  item('i2', 'PB-200', 'שקית ניילון שחורה 50x70'),
  item('i3', 'BX-1', 'קרטון משלוח גדול', { name_en: 'Large shipping box', barcode: '7290001' }),
  item('i4', 'OLD-1', 'פריט ישן', { is_active: false }),
];
const SUPPLIERS = [sup('s1', 'פלסט פלוס בע"מ'), sup('s2', 'אקמי תעשיות'), sup('s3', 'אקמי סחר'), sup('s4', 'ספק ישן', false)];

describe('norm', () => {
  it('ignores case, niqqud, quotes and punctuation', () => {
    expect(norm('  בע״מ  ')).toBe('בע מ');
    expect(norm('בע"מ')).toBe('בע מ');
    expect(norm('PB-100')).toBe('pb 100');
    expect(norm(null)).toBe('');
  });
});

describe('matchSupplier', () => {
  it('matches exactly, ignoring punctuation', () => expect(matchSupplier('פלסט פלוס בע״מ', SUPPLIERS)?.id).toBe('s1'));
  it('matches a name contained in the printed one', () => expect(matchSupplier('פלסט פלוס בע"מ - מחסן מרכזי', SUPPLIERS)?.id).toBe('s1'));
  it('refuses an ambiguous name', () => expect(matchSupplier('אקמי', SUPPLIERS)).toBeNull());
  it('never picks an inactive supplier', () => expect(matchSupplier('ספק ישן', SUPPLIERS)).toBeNull());
  it('returns null for nothing', () => {
    expect(matchSupplier(null, SUPPLIERS)).toBeNull();
    expect(matchSupplier('x', SUPPLIERS)).toBeNull();
  });
});

describe('matchItem', () => {
  it('prefers the printed SKU', () => expect(matchItem({ sku: 'pb-200', name: 'whatever' }, ITEMS)).toMatchObject({ how: 'sku', item: { id: 'i2' } }));
  it('accepts a barcode in the SKU column', () => expect(matchItem({ sku: '7290001' }, ITEMS)?.item.id).toBe('i3'));
  it('matches the exact name, Hebrew or English', () => {
    expect(matchItem({ name: 'קרטון משלוח גדול' }, ITEMS)).toMatchObject({ how: 'name', item: { id: 'i3' } });
    expect(matchItem({ name: 'large shipping box' }, ITEMS)?.item.id).toBe('i3');
  });
  it('falls back to a close name', () => expect(matchItem({ name: 'שקית ניילון שקופה' }, ITEMS)).toMatchObject({ how: 'fuzzy', item: { id: 'i1' } }));
  it('refuses two equally close names', () => expect(matchItem({ name: 'שקית ניילון' }, ITEMS)).toBeNull());
  it('never picks an inactive item', () => expect(matchItem({ sku: 'OLD-1' }, ITEMS)).toBeNull());
});

describe('matchScan', () => {
  const scan: Scanned = {
    supplier_name: 'פלסט פלוס בע"מ',
    external_ref: 'DN-77',
    document_date: '2026-11-20',
    model: 'm',
    lines: [
      { sku: 'PB-100', name: null, qty: '10', uom: 'carton' },
      { sku: 'PB-100', name: null, qty: '2.5', uom: 'carton' },
      { sku: 'BX-1', name: null, qty: '4', uom: 'pallet' },
      { sku: 'ZZZ', name: 'משהו אחר', qty: '1', uom: null },
      { sku: 'PB-200', name: null, qty: null, uom: null },
    ],
  };
  const out = matchScan(scan, ITEMS, SUPPLIERS);
  it('fills the header', () => {
    expect(out.partner?.id).toBe('s1');
    expect(out.externalRef).toBe('DN-77');
    expect(out.date).toBe('2026-11-20');
  });
  it('adds up rows of the same item as decimals', () => expect(out.rows[0]).toMatchObject({ qty: '12.5', note: '' }));
  it('notes a unit that differs from the form unit', () => expect(out.rows[1]).toMatchObject({ qty: '4', note: 'נסרק: 4 pallet' }));
  it('keeps what it could not place', () => {
    expect(out.unmatched.map((r) => r.sku)).toEqual(['ZZZ', 'PB-200']);
    expect(unmatchedText(out.unmatched)).toBe('לא זוהה בסריקה: ZZZ משהו אחר × 1\nלא זוהה בסריקה: PB-200 × ?');
  });
  it('copes with an empty reading', () => expect(matchScan({ model: 'm' }, ITEMS, SUPPLIERS)).toMatchObject({ partner: null, rows: [], unmatched: [] }));
});
