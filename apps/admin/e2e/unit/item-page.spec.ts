import { expect, test } from '@playwright/test';
import { CODE128_PATTERNS, code128Encodable, code128Symbols, code128Widths } from '@/lib/code128';
import { isItemNavList, itemNeighbours } from '@/lib/item-nav';

/* Pure helpers behind the item page: the barcode label (ITEM-4) and prev/next (ITEM-5). */

test.describe('code 128', () => {
  test('the symbol table: 107 distinct patterns, 11 modules each (stop 13)', () => {
    expect(CODE128_PATTERNS).toHaveLength(107);
    expect(new Set(CODE128_PATTERNS).size).toBe(107);
    CODE128_PATTERNS.forEach((p, i) => {
      const sum = [...p].reduce((a, c) => a + Number(c), 0);
      expect(sum, `symbol ${i}`).toBe(i === 106 ? 13 : 11);
    });
  });

  test('code B for text, with the weighted mod-103 checksum', () => {
    // start B (104) + 'A'(33)×1 + 'B'(34)×2 = 205 → 205 mod 103 = 102
    expect(code128Symbols('AB')).toEqual([104, 33, 34, 102, 106]);
    expect(code128Widths('AB')!.reduce((a, b) => a + b, 0)).toBe(11 * 4 + 13);
  });

  test('code C for an even run of digits; odd digits fall back to B', () => {
    // start C (105) + 12×1 + 34×2 = 185 → 82
    expect(code128Symbols('1234')).toEqual([105, 12, 34, 82, 106]);
    expect(code128Symbols('123')![0]).toBe(104);
    expect(code128Symbols('7290000000017')![0]).toBe(104);
  });

  test('refuses what it cannot carry', () => {
    expect(code128Encodable('')).toBe(false);
    expect(code128Encodable('שקית')).toBe(false);
    expect(code128Widths('שקית')).toBeNull();
    expect(code128Encodable('BAG-75x90-28-LD')).toBe(true);
  });
});

test.describe('item navigation list', () => {
  const list = { ids: ['a', 'b', 'c'] };
  test('neighbours, ends, and items outside the list', () => {
    expect(itemNeighbours(list, 'b')).toEqual({ prev: 'a', next: 'c', index: 1, total: 3 });
    expect(itemNeighbours(list, 'a')).toMatchObject({ prev: null, next: 'b' });
    expect(itemNeighbours(list, 'c')).toMatchObject({ prev: 'b', next: null });
    expect(itemNeighbours(list, 'z')).toBeNull();
    expect(itemNeighbours({ ids: ['a'] }, 'a')).toBeNull();
    expect(itemNeighbours(null, 'a')).toBeNull();
  });

  test('validates what comes from storage or router state', () => {
    expect(isItemNavList({ ids: ['a'], from: '/items?q=x' })).toBe(true);
    expect(isItemNavList({ ids: [1] })).toBe(false);
    expect(isItemNavList({ ids: ['a'], from: 3 })).toBe(false);
    expect(isItemNavList(null)).toBe(false);
  });
});
