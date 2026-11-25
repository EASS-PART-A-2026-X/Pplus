import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addView,
  applyView,
  clampWidth,
  COLUMNS_KEY,
  defaultColumns,
  OPTIONAL_COLUMNS,
  parseColumns,
  parsePreview,
  parseViews,
  PREVIEW_DEFAULT,
  PREVIEW_KEY,
  PREVIEW_MAX,
  PREVIEW_MIN,
  readStore,
  sameView,
  type SavedView,
  viewParams,
  VIEW_PARAMS,
  writeStore,
} from './items-view';

beforeEach(() => localStorage.clear());

describe('viewParams and applyView', () => {
  it('keeps only the view-relevant params, in the declared order', () => {
    const p = new URLSearchParams('sel=1&sort=name&q=cup&size=75&unknown=x&category=&stock=low');
    expect(viewParams(p)).toEqual({ q: 'cup', size: '75', stock: 'low', sort: 'name' });
    expect(VIEW_PARAMS).toContain('q');
  });
  it('applyView replaces the view params and leaves the rest of the URL alone', () => {
    const p = new URLSearchParams('sel=7&q=old&stock=low');
    const out = applyView(p, { size: '50', sort: '-name' });
    expect(out.get('sel')).toBe('7');
    expect(out.has('q')).toBe(false);
    expect(out.has('stock')).toBe(false);
    expect(out.get('size')).toBe('50');
    expect(out.get('sort')).toBe('-name');
  });
  it('applyView does not mutate its input', () => {
    const p = new URLSearchParams('q=a');
    applyView(p, {});
    expect(p.get('q')).toBe('a');
  });
});

describe('sameView', () => {
  it('compares key sets and values, regardless of key order', () => {
    expect(sameView({ a: '1', b: '2' }, { b: '2', a: '1' })).toBe(true);
    expect(sameView({ a: '1' }, { a: '2' })).toBe(false);
    expect(sameView({ a: '1' }, { a: '1', b: '2' })).toBe(false);
    expect(sameView({}, {})).toBe(true);
  });
});

describe('saved views', () => {
  it('parses stored views and drops malformed entries', () => {
    const raw = JSON.stringify([
      { id: '1', name: 'Low stock', params: { stock: 'low' } },
      { id: 2, name: 'bad id' },
      'nope',
      null,
    ]);
    expect(parseViews(raw)).toEqual([{ id: '1', name: 'Low stock', params: { stock: 'low' } }]);
  });
  it('returns empty for missing, malformed or non-array storage', () => {
    expect(parseViews(null)).toEqual([]);
    expect(parseViews('{broken')).toEqual([]);
    expect(parseViews('{"not":"array"}')).toEqual([]);
  });
  it('addView trims the name and ignores a blank one', () => {
    const base: SavedView[] = [];
    expect(addView(base, '   ', { q: 'x' }, 'id')).toEqual([]);
    expect(addView(base, '  מלאי נמוך  ', { stock: 'low' }, 'id')).toEqual([
      { id: 'id', name: 'מלאי נמוך', params: { stock: 'low' } },
    ]);
  });
  it('replaces a view with the same params, and one with the same name, so names stay unique', () => {
    const views: SavedView[] = [
      { id: 'a', name: 'One', params: { q: 'x' } },
      { id: 'b', name: 'Two', params: { q: 'y' } },
    ];
    const sameParams = addView(views, 'Renamed', { q: 'x' }, 'new');
    expect(sameParams.map((v) => v.name)).toEqual(['Two', 'Renamed']);
    const sameName = addView(views, 'Two', { q: 'z' }, 'new2');
    expect(sameName.map((v) => v.name)).toEqual(['One', 'Two']);
    expect(sameName.find((v) => v.name === 'Two')!.id).toBe('new2');
  });
  it('copies the params so later edits do not leak back', () => {
    const params = { q: 'x' };
    const [v] = addView([], 'n', params, 'id');
    params.q = 'changed';
    expect(v!.params).toEqual({ q: 'x' });
  });
});

describe('columns', () => {
  it('the defaults come from the column list', () => {
    const defaults = defaultColumns();
    for (const c of OPTIONAL_COLUMNS) expect(defaults[c.id]).toBe(c.on);
  });
  it('parses saved booleans and ignores everything else', () => {
    const out = parseColumns(JSON.stringify({ sku: false, on_hand: true, unknown: true, category: 'yes' }));
    expect(out.sku).toBe(false);
    expect(out.on_hand).toBe(true);
    expect(out.category).toBe(true);
    expect(out).not.toHaveProperty('unknown');
  });
  it('falls back to the defaults for missing or malformed storage', () => {
    expect(parseColumns(null)).toEqual(defaultColumns());
    expect(parseColumns('{broken')).toEqual(defaultColumns());
    expect(parseColumns('5')).toEqual(defaultColumns());
  });
  it('the storage key is versioned', () => {
    expect(COLUMNS_KEY).toBe('pplus.items.columns.v1');
  });
});

describe('preview pane preference', () => {
  it('clamps widths into range, defaulting non-numbers', () => {
    expect(clampWidth(10)).toBe(PREVIEW_MIN);
    expect(clampWidth(9999)).toBe(PREVIEW_MAX);
    expect(clampWidth(500.4)).toBe(500);
    expect(clampWidth(Number.NaN)).toBe(PREVIEW_DEFAULT);
    expect(clampWidth(Number.POSITIVE_INFINITY)).toBe(PREVIEW_DEFAULT);
  });
  it('is closed by default', () => {
    expect(parsePreview(null)).toEqual({ open: false, id: null, width: PREVIEW_DEFAULT });
    expect(parsePreview('null')).toEqual({ open: false, id: null, width: PREVIEW_DEFAULT });
    expect(parsePreview('{broken')).toEqual({ open: false, id: null, width: PREVIEW_DEFAULT });
  });
  it('restores an open pane with its item and clamped width', () => {
    expect(parsePreview(JSON.stringify({ open: true, id: 'it-1', width: 2000 }))).toEqual({
      open: true,
      id: 'it-1',
      width: PREVIEW_MAX,
    });
  });
  it('only a literal true opens it; a non-string id is dropped', () => {
    expect(parsePreview(JSON.stringify({ open: 'yes', id: 7, width: 'wide' }))).toEqual({
      open: false,
      id: null,
      width: PREVIEW_DEFAULT,
    });
  });
});

describe('storage helpers', () => {
  it('writeStore JSON-encodes and readStore returns the raw string', () => {
    writeStore(PREVIEW_KEY, { open: true });
    expect(readStore(PREVIEW_KEY)).toBe('{"open":true}');
  });
  it('swallow storage failures', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => writeStore('k', 1)).not.toThrow();
    expect(readStore('k')).toBeNull();
    set.mockRestore();
    get.mockRestore();
  });
});
