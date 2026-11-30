import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isItemNavList, itemNeighbours, readItemList, rememberItemList } from './item-nav';

beforeEach(() => sessionStorage.clear());

describe('isItemNavList', () => {
  it('accepts a list of string ids with an optional string "from"', () => {
    expect(isItemNavList({ ids: ['a', 'b'] })).toBe(true);
    expect(isItemNavList({ ids: ['a'], from: '/items?q=x' })).toBe(true);
    expect(isItemNavList({ ids: ['a'], from: null })).toBe(true);
  });
  it('rejects anything else', () => {
    expect(isItemNavList(null)).toBe(false);
    expect(isItemNavList('ids')).toBe(false);
    expect(isItemNavList({ ids: 'a' })).toBe(false);
    expect(isItemNavList({ ids: [1, 2] })).toBe(false);
    expect(isItemNavList({ ids: ['a'], from: 5 })).toBe(false);
  });
});

describe('remember and read the item list (per tab)', () => {
  it('round-trips the ids and the source URL', () => {
    rememberItemList(['x', 'y'], '/items?size=75');
    expect(readItemList()).toEqual({ ids: ['x', 'y'], from: '/items?size=75' });
  });
  it('returns undefined from as undefined when none was given', () => {
    rememberItemList(['x']);
    expect(readItemList()).toEqual({ ids: ['x'], from: undefined });
  });
  it('reads null when nothing is stored or the stored value is not a list', () => {
    expect(readItemList()).toBeNull();
    sessionStorage.setItem('pplus.items.nav.v1', '{"ids":3}');
    expect(readItemList()).toBeNull();
    sessionStorage.setItem('pplus.items.nav.v1', '{broken');
    expect(readItemList()).toBeNull();
  });
  it('is a no-op when session storage refuses the write', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => rememberItemList(['a'])).not.toThrow();
  });
  it('reads null when session storage cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readItemList()).toBeNull();
  });
});

describe('itemNeighbours', () => {
  const list = { ids: ['a', 'b', 'c'] };
  it('gives the previous and next ids and the position', () => {
    expect(itemNeighbours(list, 'b')).toEqual({ prev: 'a', next: 'c', index: 1, total: 3 });
  });
  it('has no previous at the first item and no next at the last', () => {
    expect(itemNeighbours(list, 'a')).toMatchObject({ prev: null, next: 'b' });
    expect(itemNeighbours(list, 'c')).toMatchObject({ prev: 'b', next: null });
  });
  it('is null when the item is not in the list, the list is missing, or has a single item', () => {
    expect(itemNeighbours(list, 'zzz')).toBeNull();
    expect(itemNeighbours(null, 'a')).toBeNull();
    expect(itemNeighbours({ ids: ['only'] }, 'only')).toBeNull();
  });
});
