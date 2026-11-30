import { describe, expect, it } from 'vitest';
import {
  bandOf,
  colorsOf,
  facetCount,
  facetParams,
  factsOf,
  FACET_PARAMS,
  hasOption,
  matches,
  optionRows,
  parseFacets,
  sizesOf,
  toggleFacet,
  type Facets,
  type Facts,
} from './item-facets';

const empty: Facets = { category: null, size: new Set(), band: new Set(), color: new Set(), stock: new Set(), web: false };

const facts = (p: Partial<Facts>): Facts => ({
  category: 'bags',
  kind: 'drawstring',
  size: null,
  area: 0,
  band: null,
  color: null,
  stock: 'ok',
  web: false,
  ...p,
});

describe('bandOf (micron → thickness)', () => {
  it('25 and under is thin, 26–50 medium, over 50 thick', () => {
    expect(bandOf(25)).toBe('thin');
    expect(bandOf('12')).toBe('thin');
    expect(bandOf(26)).toBe('mid');
    expect(bandOf(50)).toBe('mid');
    expect(bandOf(51)).toBe('thick');
  });
  it('is null for missing, zero, negative or non-numeric values', () => {
    expect(bandOf(null)).toBeNull();
    expect(bandOf(undefined)).toBeNull();
    expect(bandOf(0)).toBeNull();
    expect(bandOf(-3)).toBeNull();
    expect(bandOf('abc')).toBeNull();
    expect(bandOf({})).toBeNull();
  });
});

describe('factsOf', () => {
  it('describes a product for every facet', () => {
    const f = factsOf(
      {
        category_id: 'cat-1',
        name_he: 'שקית אשפה',
        spec: { size_w_cm: '75', size_h_cm: '90', micron: '28', color: 'שחורה' },
        is_published: true,
      },
      'low',
      'trash-bags',
    );
    expect(f).toMatchObject({
      category: 'cat-1',
      kind: 'drawstring',
      size: '75×90',
      area: 75 * 90,
      band: 'mid',
      color: 'שחור',
      stock: 'low',
      web: true,
    });
  });
  it('a product with no colour name has no colour facet', () => {
    const f = factsOf({ category_id: 'c', name_he: 'x', spec: {}, is_published: false }, 'ok');
    expect(f.color).toBeNull();
    expect(f.size).toBeNull();
    expect(f.web).toBe(false);
  });
  it('a colour hex with no name still counts as a named colour', () => {
    const f = factsOf({ category_id: 'c', name_he: 'x', spec: { color_hex: '#1f5fa8' }, is_published: false }, 'ok');
    expect(f.color).toBe('כחול');
  });
});

describe('parseFacets and facetParams', () => {
  const params = (q: string) => {
    const p = new URLSearchParams(q);
    return (k: string) => p.get(k);
  };
  it('reads every facet from the URL', () => {
    const f = parseFacets(params('category=c1&size=75×90,50×60&mic=thin,bogus&color=שחור&stock=out,low,nope&web=1'));
    expect(f.category).toBe('c1');
    expect([...f.size]).toEqual(['75×90', '50×60']);
    expect([...f.band]).toEqual(['thin']);
    expect([...f.color]).toEqual(['שחור']);
    expect([...f.stock]).toEqual(['out', 'low']);
    expect(f.web).toBe(true);
  });
  it('reads the legacy filter=low and filter=published links', () => {
    const low = parseFacets(params('filter=low'));
    expect([...low.stock].sort()).toEqual(['low', 'out']);
    const pub = parseFacets(params('filter=published'));
    expect(pub.web).toBe(true);
  });
  it('an empty URL gives empty facets', () => {
    expect(parseFacets(params(''))).toEqual(empty);
  });
  it('facetParams writes only what is set, and always clears the legacy filter', () => {
    const f: Facets = { ...empty, category: 'c', size: new Set(['50']), web: true };
    expect(facetParams(f)).toEqual({
      filter: null,
      category: 'c',
      size: '50',
      mic: null,
      color: null,
      stock: null,
      web: '1',
    });
  });
  it('round-trips through the URL', () => {
    const f: Facets = { category: 'c', size: new Set(['a', 'b']), band: new Set(['mid']), color: new Set(), stock: new Set(['ok']), web: false };
    const built = facetParams(f);
    const query = new URLSearchParams(Object.entries(built).filter(([, v]) => v !== null) as [string, string][]);
    expect(parseFacets((k) => query.get(k))).toEqual(f);
  });
  it('declares the URL params the facets own', () => {
    expect(FACET_PARAMS).toEqual(['filter', 'category', 'size', 'mic', 'color', 'stock', 'web']);
  });
});

describe('toggleFacet and facetCount', () => {
  it('category is single choice; tapping the chosen one clears it', () => {
    const a = toggleFacet(empty, 'category', 'c1');
    expect(a.category).toBe('c1');
    expect(toggleFacet(a, 'category', 'c2').category).toBe('c2');
    expect(toggleFacet(a, 'category', 'c1').category).toBeNull();
  });
  it('web flips', () => {
    expect(toggleFacet(empty, 'web', '').web).toBe(true);
    expect(toggleFacet({ ...empty, web: true }, 'web', '').web).toBe(false);
  });
  it('the other facets add and remove values without touching the others', () => {
    const a = toggleFacet(empty, 'size', '50');
    const b = toggleFacet(a, 'size', '75');
    expect([...b.size]).toEqual(['50', '75']);
    expect([...toggleFacet(b, 'size', '50').size]).toEqual(['75']);
    expect(a.size).not.toBe(b.size);
  });
  it('counts every active choice', () => {
    expect(facetCount(empty)).toBe(0);
    const f: Facets = { category: 'c', size: new Set(['a', 'b']), band: new Set(['thin']), color: new Set(['x']), stock: new Set(['out']), web: true };
    expect(facetCount(f)).toBe(1 + 2 + 1 + 1 + 1 + 1);
  });
});

describe('matches, hasOption and optionRows', () => {
  const rows = [
    { row: 'A', facts: facts({ category: 'bags', size: '50', band: 'thin', color: 'שחור', stock: 'out', web: true }) },
    { row: 'B', facts: facts({ category: 'bags', size: '75', band: 'mid', color: 'כחול', stock: 'ok', web: false }) },
    { row: 'C', facts: facts({ category: 'rolls', size: null, band: null, color: null, stock: 'low', web: true }) },
  ];

  it('a product must pass every facet', () => {
    const f: Facets = { ...empty, category: 'bags', stock: new Set(['out', 'low']), web: true };
    expect(rows.filter((r) => matches(r.facts, f)).map((r) => r.row)).toEqual(['A']);
  });
  it('skip ignores one facet, for its own counts', () => {
    const f: Facets = { ...empty, category: 'bags', size: new Set(['75']) };
    expect(rows.filter((r) => matches(r.facts, f, 'size')).map((r) => r.row)).toEqual(['A', 'B']);
    expect(rows.filter((r) => matches(r.facts, f, 'category')).map((r) => r.row)).toEqual(['B']);
  });
  it('a size, band or colour filter excludes products that have none of that facet', () => {
    expect(matches(rows[2]!.facts, { ...empty, size: new Set(['50']) })).toBe(false);
    expect(matches(rows[2]!.facts, { ...empty, band: new Set(['thin']) })).toBe(false);
    expect(matches(rows[2]!.facts, { ...empty, color: new Set(['שחור']) })).toBe(false);
  });
  it('hasOption checks one option of a facet', () => {
    expect(hasOption(rows[0]!.facts, 'category', 'bags')).toBe(true);
    expect(hasOption(rows[0]!.facts, 'size', '50')).toBe(true);
    expect(hasOption(rows[0]!.facts, 'band', 'thin')).toBe(true);
    expect(hasOption(rows[0]!.facts, 'color', 'שחור')).toBe(true);
    expect(hasOption(rows[0]!.facts, 'stock', 'out')).toBe(true);
    expect(hasOption(rows[0]!.facts, 'web', '')).toBe(true);
    expect(hasOption(rows[1]!.facts, 'web', '')).toBe(false);
    expect(hasOption(rows[0]!.facts, 'stock', 'ok')).toBe(false);
  });
  it('optionRows gives the rows an option would leave, under the other facets', () => {
    const f: Facets = { ...empty, category: 'bags' };
    expect(optionRows(rows, f, 'stock', 'ok')).toEqual(['B']);
    expect(optionRows(rows, f, 'size', '50')).toEqual(['A']);
  });
});

describe('sizesOf and colorsOf', () => {
  it('lists each size once, smallest area first, with a product to draw it', () => {
    const rows = [
      { row: 'big', facts: facts({ size: '120', area: 14400 }) },
      { row: 'small', facts: facts({ size: '50', area: 2500 }) },
      { row: 'small2', facts: facts({ size: '50', area: 2500 }) },
      { row: 'none', facts: facts({ size: null, area: 0 }) },
    ];
    expect(sizesOf(rows)).toEqual([
      { size: '50', row: 'small', area: 2500 },
      { size: '120', row: 'big', area: 14400 },
    ]);
  });
  it('breaks equal areas by the size label', () => {
    const rows = [
      { row: 'b', facts: facts({ size: '60', area: 100 }) },
      { row: 'a', facts: facts({ size: '50', area: 100 }) },
    ];
    expect(sizesOf(rows).map((s) => s.size)).toEqual(['50', '60']);
  });
  it('colours that occur, in the order given', () => {
    const rows = [{ facts: facts({ color: 'כחול' }) }, { facts: facts({ color: 'שחור' }) }, { facts: facts({}) }];
    expect(colorsOf(rows, ['שחור', 'לבן', 'כחול'])).toEqual(['שחור', 'כחול']);
  });
});
