import { expect, test } from '@playwright/test';
import { chainLevels, cleanSize, ladderSentence, singularCategory, skuPrefix, suggestItem } from '@/lib/item-suggest';
import { addView, applyView, clampWidth, parseColumns, parsePreview, parseViews, sameView, viewParams } from '@/lib/items-view';

/* New-item suggestions (src/lib/item-suggest.ts) and the items list preferences (src/lib/items-view.ts). */

test.describe('suggestItem (NEW-1)', () => {
  test('follows the catalog pattern BAG-75x90-28 and a Hebrew name', () => {
    expect(
      suggestItem({ categoryName: 'שקיות אשפה', siblingSkus: ['BAG-75x90-28-LD', 'BAG-50x60-18'], w: '75', h: '90', micron: '28' }),
    ).toEqual({ sku: 'BAG-75x90-28', name: 'שקית אשפה 75×90 ס״מ, 28 מיקרון' });
  });

  test('needs at least a width; height and thickness are optional', () => {
    expect(suggestItem({ categoryName: 'שקיות אשפה', w: '', h: '90' })).toBeNull();
    expect(suggestItem({ categoryName: 'ניילון מתיחה', categorySlug: 'stretch', w: '50' })).toEqual({ sku: 'STRE-50', name: 'ניילון מתיחה 50 ס״מ' });
  });

  test('sizes stay as typed, without float noise', () => {
    expect(cleanSize(' 075.50 ')).toBe('75.5');
    expect(cleanSize('0.5')).toBe('0.5');
    expect(cleanSize('0')).toBeNull();
    expect(cleanSize('abc')).toBeNull();
    expect(cleanSize('12,5')).toBe('12.5');
  });

  test('SKU prefix: the most used in the category, else the slug, else ITEM', () => {
    expect(skuPrefix(['VEST-1', 'VEST-2', 'BAG-1'])).toBe('VEST');
    expect(skuPrefix([], 'trash-bags')).toBe('TRAS');
    expect(skuPrefix([])).toBe('ITEM');
  });

  test('a category name becomes singular', () => {
    expect(singularCategory('שקיות גופיה')).toBe('שקית גופיה');
    expect(singularCategory('גלילי ניילון')).toBe('גליל ניילון');
    expect(singularCategory('ניילון מתיחה')).toBe('ניילון מתיחה');
  });
});

test.describe('ladderSentence (NEW-3)', () => {
  test('biggest unit first, counted with its gender', () => {
    const levels = chainLevels('unit', [
      { uom_code: 'roll', factor: '25' },
      { uom_code: 'carton', factor: '10' },
    ]);
    expect(ladderSentence(levels)).toBe('קרטון אחד = 10 גלילים = 250 יח׳');
    expect(ladderSentence(chainLevels('unit', [{ uom_code: 'roll', factor: '20' }]))).toBe('גליל אחד = 20 יח׳');
  });

  test('null for one level or a missing factor', () => {
    expect(ladderSentence(chainLevels('unit', []))).toBeNull();
    expect(ladderSentence(chainLevels('unit', [{ uom_code: 'roll', factor: '' }]))).toBeNull();
  });
});

test.describe('items list preferences', () => {
  test('a view keeps only its params and applies over other ones', () => {
    const p = new URLSearchParams('filter=low&sel=x&category=c1&foo=1');
    expect(viewParams(p)).toEqual({ filter: 'low', category: 'c1' });
    const next = applyView(new URLSearchParams('q=a&sel=x'), { filter: 'published' });
    expect(next.toString()).toBe('sel=x&filter=published');
    expect(sameView({ a: '1', b: '2' }, { b: '2', a: '1' })).toBe(true);
    expect(sameView({ a: '1' }, { a: '1', b: '2' })).toBe(false);
  });

  test('adding a view replaces one with the same params or name', () => {
    let v = addView([], ' נמוך ', { filter: 'low' }, 'v1');
    expect(v).toEqual([{ id: 'v1', name: 'נמוך', params: { filter: 'low' } }]);
    v = addView(v, 'נמוכים', { filter: 'low' }, 'v2');
    expect(v.map((x) => x.name)).toEqual(['נמוכים']);
    expect(addView(v, '  ', { q: 'x' }, 'v3')).toHaveLength(1);
  });

  test('stored values are parsed defensively', () => {
    expect(parseViews('not json')).toEqual([]);
    expect(parseViews('[{"id":1}]')).toEqual([]);
    expect(parseColumns('{"site":false,"bogus":true}').site).toBe(false);
    expect(parseColumns(null).on_hand).toBe(false);
    expect(parsePreview(null)).toEqual({ open: false, id: null, width: 400 });
    expect(parsePreview('{"open":true,"id":"a","width":9999}')).toEqual({ open: true, id: 'a', width: 640 });
    expect(clampWidth(10)).toBe(340);
  });
});
