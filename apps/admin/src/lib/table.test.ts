import { describe, expect, it } from 'vitest';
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
} from './table';

describe('sort URL shape', () => {
  it('parses "name" as ascending, "-name" as descending, and empty to the fallback', () => {
    expect(parseSort('name')).toEqual({ key: 'name', dir: 'asc' });
    expect(parseSort('-name')).toEqual({ key: 'name', dir: 'desc' });
    expect(parseSort(null)).toBeNull();
    expect(parseSort('', { key: 'x', dir: 'asc' })).toEqual({ key: 'x', dir: 'asc' });
    expect(parseSort('-')).toBeNull();
  });
  it('serialises back to the same text, and null to null', () => {
    expect(serializeSort({ key: 'name', dir: 'asc' })).toBe('name');
    expect(serializeSort({ key: 'name', dir: 'desc' })).toBe('-name');
    expect(serializeSort(null)).toBeNull();
  });
  it('nextSort starts a new column on its first direction and flips the same column', () => {
    expect(nextSort(null, 'a')).toEqual({ key: 'a', dir: 'asc' });
    expect(nextSort(null, 'a', 'desc')).toEqual({ key: 'a', dir: 'desc' });
    expect(nextSort({ key: 'a', dir: 'asc' }, 'a')).toEqual({ key: 'a', dir: 'desc' });
    expect(nextSort({ key: 'a', dir: 'desc' }, 'a')).toEqual({ key: 'a', dir: 'asc' });
    expect(nextSort({ key: 'a', dir: 'desc' }, 'b')).toEqual({ key: 'b', dir: 'asc' });
  });
  it('sameSort compares key and direction, null-safe', () => {
    expect(sameSort(null, null)).toBe(true);
    expect(sameSort({ key: 'a', dir: 'asc' }, { key: 'a', dir: 'asc' })).toBe(true);
    expect(sameSort({ key: 'a', dir: 'asc' }, { key: 'a', dir: 'desc' })).toBe(false);
    expect(sameSort(null, { key: 'a', dir: 'asc' })).toBe(false);
  });
  it('ariaSort maps to the ARIA values', () => {
    expect(ariaSort({ key: 'a', dir: 'asc' }, 'a')).toBe('ascending');
    expect(ariaSort({ key: 'a', dir: 'desc' }, 'a')).toBe('descending');
    expect(ariaSort({ key: 'a', dir: 'desc' }, 'b')).toBe('none');
    expect(ariaSort(null, 'a')).toBe('none');
  });
});

describe('withParams', () => {
  it('sets, removes on null/undefined/empty, and keeps unrelated keys', () => {
    const base = new URLSearchParams('sel=1&q=old&sort=name');
    const next = withParams(base, { q: 'new', sort: null, tab: undefined, f: '' });
    expect(next.get('q')).toBe('new');
    expect(next.has('sort')).toBe(false);
    expect(next.get('sel')).toBe('1');
    expect(next.has('tab')).toBe(false);
    expect(next.has('f')).toBe(false);
  });
  it('does not mutate the input', () => {
    const base = new URLSearchParams('q=a');
    withParams(base, { q: 'b' });
    expect(base.get('q')).toBe('a');
  });
});

describe('normalizeSearch and matching', () => {
  it('lowercases, drops Hebrew points and collapses whitespace', () => {
    expect(normalizeSearch('  Hello   WORLD ')).toBe('hello world');
    expect(normalizeSearch('שַׂקִּית')).toBe('שקית');
  });
  it('unifies dimension signs so "75X90" finds "75×90"', () => {
    expect(normalizeSearch('75X90')).toBe('75×90');
    expect(normalizeSearch('75 * 90')).toBe('75×90');
    expect(normalizeSearch('75x90')).toBe('75×90');
    expect(matchesSearch('שקית 75×90', '75X90')).toBe(true);
  });
  it('every word of the query must appear, in any order', () => {
    expect(matchesSearch('Blue cup large', 'large blue')).toBe(true);
    expect(matchesSearch('Blue cup', 'blue plate')).toBe(false);
  });
  it('an empty query matches everything', () => {
    expect(matchesSearch('anything', '   ')).toBe(true);
  });
  it('searchRows keeps matches in order, and returns a copy when the query is blank', () => {
    const rows = [{ t: 'alpha' }, { t: 'beta' }, { t: 'alphabet' }];
    expect(searchRows(rows, 'alpha', (r) => r.t).map((r) => r.t)).toEqual(['alpha', 'alphabet']);
    const all = searchRows(rows, '', (r) => r.t);
    expect(all).toEqual(rows);
    expect(all).not.toBe(rows);
  });
});

describe('compareValues', () => {
  it('compares numbers, booleans and dates numerically', () => {
    expect(compareValues(1, 2)).toBeLessThan(0);
    expect(compareValues(true, false)).toBeGreaterThan(0);
    expect(compareValues(new Date('2026-01-02'), new Date('2026-01-01'))).toBeGreaterThan(0);
    expect(compareValues(2, 1, 'desc')).toBeLessThan(0);
  });
  it('compares text with Hebrew collation and numeric awareness', () => {
    expect(compareValues('item 2', 'item 10')).toBeLessThan(0);
    expect(compareValues('א', 'ב')).toBeLessThan(0);
    expect(compareValues('A', 'a')).toBe(0);
  });
  it('sends empty values last in both directions', () => {
    expect(compareValues(null, 1)).toBeGreaterThan(0);
    expect(compareValues(1, null)).toBeLessThan(0);
    expect(compareValues(null, 1, 'desc')).toBeGreaterThan(0);
    expect(compareValues(undefined, '')).toBe(0);
    expect(compareValues(Number.NaN, 3)).toBeGreaterThan(0);
  });
});

describe('sortRows', () => {
  const rows = [
    { id: 1, n: 'b', q: 2 },
    { id: 2, n: 'a', q: null },
    { id: 3, n: 'c', q: 2 },
    { id: 4, n: 'd', q: 1 },
  ];
  const value = (r: (typeof rows)[number], k: string) => (r as Record<string, unknown>)[k] as string | number | null;
  it('returns the rows unchanged with no sort', () => {
    expect(sortRows(rows, null, value).map((r) => r.id)).toEqual([1, 2, 3, 4]);
  });
  it('sorts by a column, keeping the original order for ties, and empties last', () => {
    expect(sortRows(rows, { key: 'q', dir: 'asc' }, value).map((r) => r.id)).toEqual([4, 1, 3, 2]);
    expect(sortRows(rows, { key: 'q', dir: 'desc' }, value).map((r) => r.id)).toEqual([1, 3, 4, 2]);
  });
  it('a key without a value keeps the order', () => {
    expect(sortRows(rows, { key: 'missing', dir: 'asc' }, () => undefined).map((r) => r.id)).toEqual([1, 2, 3, 4]);
  });
});

describe('display text', () => {
  it('shownText: all rows, or "shown of total"', () => {
    expect(shownText(5, 5)).toBe('5 שורות');
    expect(shownText(50, 230)).toBe('מוצגות 50 מתוך 230');
    expect(shownText(1000, 2300)).toBe('מוצגות 1,000 מתוך 2,300');
  });
  it('selectedText: singular for one, count otherwise', () => {
    expect(selectedText(1)).toBe('שורה אחת נבחרה');
    expect(selectedText(3)).toBe('3 נבחרו');
  });
});

describe('stepIndex (J/K and arrows)', () => {
  it('moves within the list and stops at the ends', () => {
    expect(stepIndex(0, 3, 1)).toBe(1);
    expect(stepIndex(2, 3, 1)).toBe(2);
    expect(stepIndex(0, 3, -1)).toBe(0);
  });
  it('enters from the edge when nothing is focused', () => {
    expect(stepIndex(-1, 3, 1)).toBe(0);
    expect(stepIndex(-1, 3, -1)).toBe(2);
  });
  it('returns -1 for an empty list', () => {
    expect(stepIndex(0, 0, 1)).toBe(-1);
  });
});
