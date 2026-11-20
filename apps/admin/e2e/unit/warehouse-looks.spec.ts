import { expect, test } from '@playwright/test';
import { KRAFT, PALETTE, defaultPack, isHex, parseLooks, patchLooks } from '@/features/warehouse/looks';

/* The per-device product looks on the warehouse map (src/features/warehouse/looks.ts). */

test.describe('defaultPack', () => {
  test('maps the seed units to a packaging', () => {
    expect(defaultPack('carton')).toBe('carton');
    expect(defaultPack('roll')).toBe('wrapped');
    expect(defaultPack('unit')).toBe('carton');
    expect(defaultPack('pallet')).toBe('carton');
    expect(defaultPack('kg')).toBe('carton');
  });

  test('recognises box, bag and bundle words, in English and Hebrew, any case', () => {
    expect(defaultPack('Box')).toBe('carton');
    expect(defaultPack('קרטון')).toBe('carton');
    expect(defaultPack('bag')).toBe('bag');
    expect(defaultPack('SACK')).toBe('bag');
    expect(defaultPack('שק')).toBe('bag');
    expect(defaultPack('pack')).toBe('wrapped');
    expect(defaultPack('bundle')).toBe('wrapped');
    expect(defaultPack('')).toBe('carton');
  });
});

test.describe('parseLooks', () => {
  test('keeps well-formed entries and normalises colours to upper case', () => {
    const raw = JSON.stringify({ a: { color: '#aabbcc', pack: 'bag' }, b: { pack: 'wrapped' }, c: { color: '#123456' } });
    expect(parseLooks(raw)).toEqual({ a: { color: '#AABBCC', pack: 'bag' }, b: { pack: 'wrapped' }, c: { color: '#123456' } });
  });

  test('drops invalid colours and packs, and entries left empty', () => {
    const raw = JSON.stringify({
      a: { color: 'red', pack: 'barrel' },
      b: { color: '#abc', pack: 'carton' },
      c: { color: '#12345g' },
      d: 'bag',
      e: null,
      f: { color: '#ABCDEF;background:url(x)' },
    });
    expect(parseLooks(raw)).toEqual({ b: { pack: 'carton' } });
  });

  test('never throws on garbage', () => {
    expect(parseLooks(null)).toEqual({});
    expect(parseLooks('')).toEqual({});
    expect(parseLooks('{not json')).toEqual({});
    expect(parseLooks('[1,2]')).toEqual({});
    expect(parseLooks('"x"')).toEqual({});
    expect(parseLooks('42')).toEqual({});
  });
});

test.describe('patchLooks', () => {
  test('merges a patch, and null resets the item', () => {
    let l = patchLooks({}, 'a', { color: '#c9a47c' });
    expect(l).toEqual({ a: { color: '#C9A47C' } });
    l = patchLooks(l, 'a', { pack: 'bag' });
    expect(l).toEqual({ a: { color: '#C9A47C', pack: 'bag' } });
    const before = l;
    l = patchLooks(l, 'a', null);
    expect(l).toEqual({});
    expect(before).toEqual({ a: { color: '#C9A47C', pack: 'bag' } }); // not mutated
  });

  test('ignores invalid values in a patch', () => {
    // @ts-expect-error — a bad pack from outside the type system
    expect(patchLooks({}, 'a', { color: 'blue', pack: 'barrel' })).toEqual({});
  });
});

test('the palette is valid, distinct, includes the map kraft and no pure primaries', () => {
  expect(PALETTE.length).toBeGreaterThanOrEqual(8);
  expect(PALETTE.length).toBeLessThanOrEqual(10);
  expect(PALETTE.every((p) => isHex(p.hex) && p.name.length > 0)).toBe(true);
  expect(new Set(PALETTE.map((p) => p.hex)).size).toBe(PALETTE.length);
  expect(PALETTE.map((p) => p.hex)).toContain(KRAFT);
  for (const bad of ['#FF0000', '#00FF00', '#0000FF', '#FFFF00']) expect(PALETTE.map((p) => p.hex)).not.toContain(bad);
});
