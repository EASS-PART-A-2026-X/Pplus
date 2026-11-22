import { expect, test } from '@playwright/test';
import {
  ariaSort,
  compareValues,
  matchesSearch,
  nextSort,
  normalizeSearch,
  parseSort,
  sameSort,
  searchRows,
  selectedText,
  serializeSort,
  shownText,
  sortRows,
  stepIndex,
  withParams,
} from '@/lib/table';

test.describe('sort in the URL', () => {
  test('"key" is ascending, "-key" descending, empty falls back', () => {
    expect(parseSort('name')).toEqual({ key: 'name', dir: 'asc' });
    expect(parseSort('-date')).toEqual({ key: 'date', dir: 'desc' });
    expect(parseSort(null)).toBeNull();
    expect(parseSort('', { key: 'x', dir: 'desc' })).toEqual({ key: 'x', dir: 'desc' });
    expect(parseSort('-', { key: 'x', dir: 'asc' })).toEqual({ key: 'x', dir: 'asc' });
  });
  test('round-trips', () => {
    for (const s of [{ key: 'a', dir: 'asc' }, { key: 'b', dir: 'desc' }] as const) expect(parseSort(serializeSort(s))).toEqual(s);
    expect(serializeSort(null)).toBeNull();
  });
  test('a header click: new column starts at its first direction, the same column flips', () => {
    expect(nextSort(null, 'qty', 'desc')).toEqual({ key: 'qty', dir: 'desc' });
    expect(nextSort({ key: 'qty', dir: 'desc' }, 'qty')).toEqual({ key: 'qty', dir: 'asc' });
    expect(nextSort({ key: 'qty', dir: 'asc' }, 'name')).toEqual({ key: 'name', dir: 'asc' });
    expect(sameSort({ key: 'a', dir: 'asc' }, { key: 'a', dir: 'asc' })).toBe(true);
    expect(sameSort(null, { key: 'a', dir: 'asc' })).toBe(false);
  });
  test('aria-sort', () => {
    expect(ariaSort({ key: 'a', dir: 'asc' }, 'a')).toBe('ascending');
    expect(ariaSort({ key: 'a', dir: 'desc' }, 'a')).toBe('descending');
    expect(ariaSort({ key: 'a', dir: 'asc' }, 'b')).toBe('none');
    expect(ariaSort(null, 'a')).toBe('none');
  });
});

test.describe('withParams', () => {
  test('sets, removes empty values, and keeps params it was not told about', () => {
    const p = new URLSearchParams('sel=7&status=draft&q=abc');
    const n = withParams(p, { status: null, q: '', supplier: 's1' });
    expect(n.toString()).toBe('sel=7&supplier=s1');
    expect(p.toString()).toBe('sel=7&status=draft&q=abc'); // not mutated
  });
});

test.describe('search', () => {
  test('normalises case, Hebrew points, dimension signs and spaces', () => {
    expect(normalizeSearch('  Bag  75 X 90 ')).toBe('bag 75×90');
    expect(normalizeSearch('75x90')).toBe('75×90');
    expect(normalizeSearch('75*90')).toBe('75×90');
    expect(normalizeSearch('שַׂקִּית')).toBe('שקית');
  });
  test('every word must appear, in any order', () => {
    expect(matchesSearch('שקית אשפה 75×90 שחורה', '75x90 שקית')).toBe(true);
    expect(matchesSearch('שקית אשפה 75×90 שחורה', 'לבנה')).toBe(false);
    expect(matchesSearch('anything', '   ')).toBe(true);
  });
  test('searchRows filters by the row text and copies when the query is empty', () => {
    const rows = [{ n: 'BAG-50x60' }, { n: 'BAG-75x90' }];
    expect(searchRows(rows, '75X90', (r) => r.n)).toEqual([{ n: 'BAG-75x90' }]);
    const all = searchRows(rows, '', (r) => r.n);
    expect(all).toEqual(rows);
    expect(all).not.toBe(rows);
  });
});

test.describe('sorting', () => {
  test('numbers by value, Hebrew text with numeric collation, empties last both ways', () => {
    expect(compareValues(2, 10)).toBeLessThan(0);
    expect(compareValues(2, 10, 'desc')).toBeGreaterThan(0);
    expect(compareValues('שקית 9', 'שקית 10')).toBeLessThan(0);
    expect(compareValues(null, 1)).toBeGreaterThan(0);
    expect(compareValues(null, 1, 'desc')).toBeGreaterThan(0);
    expect(compareValues(new Date('2026-01-01'), new Date('2026-02-01'))).toBeLessThan(0);
  });
  test('sortRows is stable and keeps the order with no sort', () => {
    const rows = [
      { id: 'a', q: 2 },
      { id: 'b', q: 1 },
      { id: 'c', q: 2 },
      { id: 'd', q: null },
    ];
    const v = (r: (typeof rows)[number], k: string) => (k === 'q' ? r.q : undefined);
    expect(sortRows(rows, { key: 'q', dir: 'asc' }, v).map((r) => r.id)).toEqual(['b', 'a', 'c', 'd']);
    expect(sortRows(rows, { key: 'q', dir: 'desc' }, v).map((r) => r.id)).toEqual(['a', 'c', 'b', 'd']);
    expect(sortRows(rows, null, v).map((r) => r.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(sortRows(rows, { key: 'nope', dir: 'asc' }, v).map((r) => r.id)).toEqual(['a', 'b', 'c', 'd']);
  });
});

test.describe('keyboard and footer text', () => {
  test('J/K stay inside the list and enter at the edge', () => {
    expect(stepIndex(-1, 5, 1)).toBe(0);
    expect(stepIndex(-1, 5, -1)).toBe(4);
    expect(stepIndex(4, 5, 1)).toBe(4);
    expect(stepIndex(0, 5, -1)).toBe(0);
    expect(stepIndex(2, 5, 1)).toBe(3);
    expect(stepIndex(0, 0, 1)).toBe(-1);
  });
  test('counts in Hebrew', () => {
    expect(shownText(50, 230)).toBe('מוצגות 50 מתוך 230');
    expect(shownText(12, 12)).toBe('12 שורות');
    expect(shownText(1200, 1200)).toBe('1,200 שורות');
    expect(selectedText(1)).toBe('שורה אחת נבחרה');
    expect(selectedText(3)).toBe('3 נבחרו');
  });
});
