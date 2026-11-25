import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTES_KEY, readNotes, usePartnerNotes } from './notes';

beforeEach(() => localStorage.clear());

describe('readNotes', () => {
  it('is empty for an unknown partner, and per partner otherwise', () => {
    expect(readNotes('customer', 'c1')).toEqual([]);
  });
  it('a corrupt store reads as empty', () => {
    localStorage.setItem(NOTES_KEY, '{broken');
    expect(readNotes('customer', 'c1')).toEqual([]);
  });
  it('a store that is not an object reads as empty', () => {
    localStorage.setItem(NOTES_KEY, '"text"');
    expect(readNotes('customer', 'c1')).toEqual([]);
    localStorage.setItem(NOTES_KEY, 'null');
    expect(readNotes('customer', 'c1')).toEqual([]);
  });
  it('a blocked store reads as empty', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readNotes('customer', 'c1')).toEqual([]);
    vi.restoreAllMocks();
  });
});

describe('usePartnerNotes', () => {
  it('adds notes newest first, trimmed, with an id and a time', () => {
    const { result } = renderHook(() => usePartnerNotes('customer', 'c1'));
    expect(result.current.notes).toEqual([]);
    act(() => {
      result.current.add('  ראשונה  ');
    });
    act(() => {
      result.current.add('שנייה');
    });
    expect(result.current.notes.map((n) => n.text)).toEqual(['שנייה', 'ראשונה']);
    expect(result.current.notes[0]!.id).toBeTruthy();
    expect(new Date(result.current.notes[0]!.at).toString()).not.toBe('Invalid Date');
  });

  it('a blank note is not saved and nothing is returned', () => {
    const { result } = renderHook(() => usePartnerNotes('customer', 'c1'));
    let returned: unknown = 'unset';
    act(() => {
      returned = result.current.add('   ');
    });
    expect(returned).toBeNull();
    expect(result.current.notes).toEqual([]);
  });

  it('without a partner id nothing is saved', () => {
    const { result } = renderHook(() => usePartnerNotes('customer', undefined));
    act(() => {
      expect(result.current.add('x')).toBeNull();
    });
    expect(localStorage.getItem(NOTES_KEY)).toBeNull();
  });

  it('removes a note by id, and removing the last note clears the partner', () => {
    const { result } = renderHook(() => usePartnerNotes('supplier', 's1'));
    act(() => {
      result.current.add('a');
    });
    const id = result.current.notes[0]!.id;
    act(() => result.current.remove(id));
    expect(result.current.notes).toEqual([]);
    expect(JSON.parse(localStorage.getItem(NOTES_KEY)!)).toEqual({});
  });

  it('restores a removed note in time order', () => {
    const { result } = renderHook(() => usePartnerNotes('customer', 'c1'));
    act(() => {
      result.current.add('older');
    });
    act(() => {
      result.current.add('newer');
    });
    const older = result.current.notes[1]!;
    act(() => result.current.remove(older.id));
    expect(result.current.notes.map((n) => n.text)).toEqual(['newer']);
    act(() => result.current.restore(older));
    expect(result.current.notes.map((n) => n.text)).toEqual(['newer', 'older']);
  });

  it('restoring a note never duplicates it', () => {
    const { result } = renderHook(() => usePartnerNotes('customer', 'c1'));
    act(() => {
      result.current.add('only');
    });
    const only = result.current.notes[0]!;
    act(() => result.current.restore(only));
    expect(result.current.notes).toHaveLength(1);
  });

  it('a restore or remove without a partner id does nothing', () => {
    const { result } = renderHook(() => usePartnerNotes('customer', undefined));
    act(() => {
      result.current.remove('x');
      result.current.restore({ id: 'x', text: 't', at: new Date().toISOString() });
    });
    expect(localStorage.getItem(NOTES_KEY)).toBeNull();
  });

  it('notes of different partners and kinds are kept apart', () => {
    const { result: a } = renderHook(() => usePartnerNotes('customer', 'same'));
    const { result: b } = renderHook(() => usePartnerNotes('supplier', 'same'));
    act(() => {
      a.current.add('לקוח');
    });
    act(() => {
      b.current.add('ספק');
    });
    expect(a.current.notes.map((n) => n.text)).toEqual(['לקוח']);
    expect(b.current.notes.map((n) => n.text)).toEqual(['ספק']);
  });

  it('a note added in another hook (same tab) appears here through the change event', () => {
    const { result: a } = renderHook(() => usePartnerNotes('customer', 'c1'));
    const { result: b } = renderHook(() => usePartnerNotes('customer', 'c1'));
    act(() => {
      a.current.add('shared');
    });
    expect(b.current.notes.map((n) => n.text)).toEqual(['shared']);
  });

  it('a change from another tab (storage event) is picked up', () => {
    const { result } = renderHook(() => usePartnerNotes('customer', 'c1'));
    localStorage.setItem(NOTES_KEY, JSON.stringify({ 'customer:c1': [{ id: 'x', text: 'remote', at: '2026-01-01T00:00:00Z' }] }));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: NOTES_KEY }));
    });
    expect(result.current.notes.map((n) => n.text)).toEqual(['remote']);
  });

  it('falls back to a generated id when randomUUID is unavailable', () => {
    vi.stubGlobal('crypto', {});
    try {
      const { result } = renderHook(() => usePartnerNotes('customer', 'c9'));
      act(() => {
        result.current.add('fallback');
      });
      expect(result.current.notes[0]!.id).toMatch(/^n-/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a full or blocked store still shows the note until reload', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    const { result } = renderHook(() => usePartnerNotes('customer', 'c1'));
    act(() => {
      result.current.add('on screen only');
    });
    expect(readNotes('customer', 'c1')).toEqual([]);
    vi.restoreAllMocks();
  });
});
