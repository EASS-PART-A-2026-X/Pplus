import { expect, test } from '@playwright/test';
import {
  bandOf,
  colorsOf,
  facetCount,
  facetParams,
  factsOf,
  matches,
  optionRows,
  parseFacets,
  sizesOf,
  toggleFacet,
  type Facts,
} from '@/lib/item-facets';

/* The items list's icon filters (src/lib/item-facets.ts, ITM-8). */

const params = (s: string) => {
  const p = new URLSearchParams(s);
  return (k: string) => p.get(k);
};
const item = (spec: Record<string, unknown>, extra: Partial<{ category_id: string; name_he: string; is_published: boolean }> = {}) => ({
  category_id: 'cat-trash',
  name_he: 'שקית אשפה',
  is_published: false,
  spec,
  ...extra,
});

test.describe('facts of a product', () => {
  test('micron bands: 25 and under thin, to 50 medium, above thick', () => {
    expect([bandOf('18'), bandOf(25), bandOf('26'), bandOf(50), bandOf('51'), bandOf(null), bandOf('x')]).toEqual([
      'thin',
      'thin',
      'mid',
      'mid',
      'thick',
      null,
      null,
    ]);
  });

  test('size, colour, band, stock and website come off the spec and the item', () => {
    const f = factsOf(item({ size_w_cm: '75', size_h_cm: '90', micron: '28', color: 'שחורה' }, { is_published: true }), 'low', 'trash-bags');
    expect(f).toMatchObject({ category: 'cat-trash', kind: 'drawstring', size: '75×90', area: 6750, band: 'mid', color: 'שחור', stock: 'low', web: true });
  });

  test('a product that names no colour has none (not the grey it is drawn in)', () => {
    expect(factsOf(item({ size_w_cm: '50', size_h_cm: '60' }), 'ok').color).toBeNull();
    expect(factsOf(item({ color: 'שקוף' }), 'ok').color).toBe('שקוף');
    expect(factsOf(item({ color_hex: '#1f5fa8' }), 'ok').color).toBe('כחול');
  });

  test('stretch film has one dimension; a dispenser has no size', () => {
    expect(factsOf(item({ size_w_cm: '50' }, { name_he: 'ניילון מתיחה 50' }), 'ok').size).toBe('50');
    expect(factsOf(item({ material: 'PP' }, { name_he: 'מתקן' }), 'ok').size).toBeNull();
  });
});

test.describe('facets in the URL', () => {
  test('reads lists and the single category', () => {
    const f = parseFacets(params('category=c1&size=75×90,50×60&mic=thin,bogus&color=שחור&stock=out&web=1'));
    expect(f.category).toBe('c1');
    expect([...f.size]).toEqual(['75×90', '50×60']);
    expect([...f.band]).toEqual(['thin']);
    expect([...f.color]).toEqual(['שחור']);
    expect([...f.stock]).toEqual(['out']);
    expect(f.web).toBe(true);
    expect(facetCount(f)).toBe(7);
  });

  test('old links still work: filter=low is out + low, filter=published is the website', () => {
    expect([...parseFacets(params('filter=low')).stock].sort()).toEqual(['low', 'out']);
    expect(parseFacets(params('filter=published')).web).toBe(true);
  });

  test('writes back without the old filter param, empty facets as null', () => {
    const f = toggleFacet(parseFacets(params('filter=low')), 'stock', 'out');
    expect(facetParams(f)).toEqual({ filter: null, category: null, size: null, mic: null, color: null, stock: 'low', web: null });
  });

  test('category is single-choice; tapping it again clears it. Others add up', () => {
    let f = parseFacets(params(''));
    f = toggleFacet(f, 'category', 'a');
    f = toggleFacet(f, 'category', 'b');
    expect(f.category).toBe('b');
    expect(toggleFacet(f, 'category', 'b').category).toBeNull();
    f = toggleFacet(toggleFacet(f, 'size', '75×90'), 'size', '50×60');
    expect([...f.size]).toEqual(['75×90', '50×60']);
    expect([...toggleFacet(f, 'size', '75×90').size]).toEqual(['50×60']);
    expect(toggleFacet(f, 'web', '1').web).toBe(true);
  });
});

test.describe('matching and counts', () => {
  const facts = (p: Partial<Facts>): Facts => ({
    category: 'c1',
    kind: 'drawstring',
    size: '75×90',
    area: 6750,
    band: 'mid',
    color: 'שחור',
    stock: 'ok',
    web: false,
    ...p,
  });
  const rows = [
    { row: 'a', facts: facts({}) },
    { row: 'b', facts: facts({ size: '50×60', area: 3000, color: 'שקוף', stock: 'low' }) },
    { row: 'c', facts: facts({ category: 'c2', size: null, area: 0, color: null, band: null, stock: 'out', web: true }) },
  ];

  test('every facet must hold; a product without the property never matches a chosen option', () => {
    const f = parseFacets(params('color=שחור'));
    expect(rows.filter((r) => matches(r.facts, f)).map((r) => r.row)).toEqual(['a']);
    const g = parseFacets(params('stock=out,low&category=c1'));
    expect(rows.filter((r) => matches(r.facts, g)).map((r) => r.row)).toEqual(['b']);
  });

  test("an option's rows apply the other facets but not its own", () => {
    const f = parseFacets(params('size=75×90&category=c1'));
    // Sizes ignore the chosen size, so 50×60 still counts 1.
    expect(optionRows(rows, f, 'size', '50×60')).toEqual(['b']);
    // Category ignores the chosen category but keeps the size: c2 has no 75×90.
    expect(optionRows(rows, f, 'category', 'c2')).toEqual([]);
    expect(optionRows(rows, f, 'web', '1')).toEqual([]);
    expect(optionRows(rows, parseFacets(params('')), 'web', '1')).toEqual(['c']);
  });

  test('the size shelf is smallest first, one entry per size', () => {
    expect(sizesOf([...rows, { row: 'd', facts: facts({}) }]).map((s) => [s.size, s.row])).toEqual([
      ['50×60', 'b'],
      ['75×90', 'a'],
    ]);
  });

  test('colours keep the picker order', () => {
    expect(colorsOf(rows, ['שחור', 'שקוף', 'לבן'])).toEqual(['שחור', 'שקוף']);
  });
});
