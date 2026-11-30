import { describe, expect, it } from 'vitest';
import { chainLevels, cleanSize, ladderSentence, singularCategory, skuPrefix, suggestItem } from './item-suggest';

describe('cleanSize', () => {
  it('trims, accepts a comma as the decimal point and drops trailing zeros', () => {
    expect(cleanSize(' 75 ')).toBe('75');
    expect(cleanSize('75.0')).toBe('75');
    expect(cleanSize('0,5')).toBe('0.5');
    expect(cleanSize('75.50')).toBe('75.5');
    expect(cleanSize('007')).toBe('7');
  });
  it('returns null for empty, zero, negative or non-numeric input', () => {
    expect(cleanSize('')).toBeNull();
    expect(cleanSize(null)).toBeNull();
    expect(cleanSize(undefined)).toBeNull();
    expect(cleanSize('0')).toBeNull();
    expect(cleanSize('0.0')).toBeNull();
    expect(cleanSize('-5')).toBeNull();
    expect(cleanSize('12a')).toBeNull();
  });
});

describe('skuPrefix', () => {
  it('uses the most common letter prefix among the sibling SKUs', () => {
    expect(skuPrefix(['BAG-75x90', 'BAG-50x60', 'TRS-1'])).toBe('BAG');
  });
  it('is case-insensitive when counting and returns upper case', () => {
    expect(skuPrefix(['bag-1', 'BAG-2', 'trs-3'])).toBe('BAG');
  });
  it('ignores SKUs that do not start with a 2–8 letter prefix', () => {
    expect(skuPrefix(['1-ABC', 'x-1'])).toBe('ITEM');
  });
  it('falls back to the first four letters of the slug, then ITEM', () => {
    expect(skuPrefix([], 'trash-bags')).toBe('TRAS');
    expect(skuPrefix([], '---')).toBe('ITEM');
    expect(skuPrefix([])).toBe('ITEM');
  });
});

describe('singularCategory', () => {
  it('turns the plural category names into singular product names', () => {
    expect(singularCategory('שקיות אשפה')).toBe('שקית אשפה');
    expect(singularCategory('גלילי ניילון')).toBe('גליל ניילון');
  });
  it('leaves other names alone and trims them', () => {
    expect(singularCategory('  כוסות  ')).toBe('כוסות');
  });
});

describe('suggestItem', () => {
  it('needs at least a width', () => {
    expect(suggestItem({ w: '' })).toBeNull();
    expect(suggestItem({ w: null, h: '90' })).toBeNull();
  });
  it('builds SKU and Hebrew name from category, size and thickness', () => {
    expect(
      suggestItem({
        categoryName: 'שקיות אשפה',
        categorySlug: 'trash-bags',
        siblingSkus: ['BAG-50x60-18'],
        w: '75',
        h: '90',
        micron: '28',
      }),
    ).toEqual({ sku: 'BAG-75x90-28', name: 'שקית אשפה 75×90 ס״מ, 28 מיקרון' });
  });
  it('uses one dimension when there is no height, and a generic base without a category', () => {
    expect(suggestItem({ w: '50' })).toEqual({ sku: 'ITEM-50', name: 'מוצר 50 ס״מ' });
  });
  it('leaves out the micron when it is missing', () => {
    expect(suggestItem({ categoryName: 'גלילי ניילון', w: '30', micron: '' })).toEqual({
      sku: 'ITEM-30',
      name: 'גליל ניילון 30 ס״מ',
    });
  });
});

describe('ladderSentence', () => {
  it('reads the chain biggest unit first, each smaller unit as a count of it', () => {
    expect(
      ladderSentence([
        { code: 'unit', toBase: 1 },
        { code: 'roll', toBase: 25 },
        { code: 'carton', toBase: 250 },
      ]),
    ).toBe('קרטון אחד = 10 גלילים = 250 יח׳');
  });
  it('needs at least two levels with positive factors', () => {
    expect(ladderSentence([{ code: 'unit', toBase: 1 }])).toBeNull();
    expect(ladderSentence([{ code: 'unit', toBase: 1 }, { code: 'roll', toBase: 0 }])).toBeNull();
  });
  it('uses the generic "1 <unit>" wording for a unit with no fixed phrase', () => {
    expect(ladderSentence([{ code: 'unit', toBase: 1 }, { code: 'kg', toBase: 10 }])).toBe('1 ק״ג = 10 יח׳');
  });
});

describe('chainLevels', () => {
  it('multiplies each step by how many of the previous unit it holds', () => {
    expect(
      chainLevels('unit', [
        { uom_code: 'roll', factor: '25' },
        { uom_code: 'carton', factor: '10' },
      ]),
    ).toEqual([
      { code: 'unit', toBase: 1 },
      { code: 'roll', toBase: 25 },
      { code: 'carton', toBase: 250 },
    ]);
  });
  it('a missing or non-numeric factor makes that level and above zero', () => {
    const out = chainLevels('unit', [
      { uom_code: 'roll', factor: '' },
      { uom_code: 'carton', factor: '10' },
    ]);
    expect(out.map((l) => l.toBase)).toEqual([1, 0, 0]);
  });
});
