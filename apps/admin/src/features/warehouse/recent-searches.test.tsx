import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Item } from '@/features/warehouse/model';
import { useRecentSearches } from './recent-searches';

const item = (id: string): Item => ({ id, sku: id.toUpperCase(), name: `מוצר ${id}`, unit: 'carton', onHand: 1, low: false });
const items = ['a', 'b', 'c', 'd', 'e', 'f'].map(item);

beforeEach(() => localStorage.clear());

describe('useRecentSearches', () => {
  it('keeps the last five products found, newest first, without repeats', () => {
    const { result } = renderHook(() => useRecentSearches(items));
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'c']) act(() => result.current.remember(id));
    expect(result.current.recent.map((i) => i.id)).toEqual(['c', 'f', 'e', 'd', 'b']);
  });

  it('survives a reload on this device and drops products no longer in the catalogue', () => {
    const first = renderHook(() => useRecentSearches(items));
    act(() => first.result.current.remember('a'));
    act(() => first.result.current.remember('b'));
    const { result } = renderHook(() => useRecentSearches(items.filter((i) => i.id !== 'a')));
    expect(result.current.recent.map((i) => i.id)).toEqual(['b']);
  });

  it('starts empty when the stored list is unreadable', () => {
    localStorage.setItem('pplus.warehouse.recent.v1', '{broken');
    const { result } = renderHook(() => useRecentSearches(items));
    expect(result.current.recent).toEqual([]);
  });
});
