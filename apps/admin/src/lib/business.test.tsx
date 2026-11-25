import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUSINESS_KEY,
  EMPTY_BUSINESS,
  isValidIsraeliId,
  LOGO_MAX_BYTES,
  readBusinessDetails,
  useBusinessDetails,
  writeBusinessDetails,
} from './business';

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('readBusinessDetails', () => {
  it('returns the empty record when nothing is stored', () => {
    expect(readBusinessDetails()).toEqual(EMPTY_BUSINESS);
  });

  it('returns the stored record and reuses the same object while storage is unchanged', () => {
    writeBusinessDetails({ name: 'חנות', tax_id: '123', address: 'רחוב', logo: '' });
    const first = readBusinessDetails();
    expect(first).toEqual({ name: 'חנות', tax_id: '123', address: 'רחוב', logo: '' });
    expect(readBusinessDetails()).toBe(first);
  });

  it('fills missing or wrongly typed fields with empty strings', () => {
    localStorage.setItem(BUSINESS_KEY, JSON.stringify({ name: 'A', tax_id: 5, logo: null }));
    expect(readBusinessDetails()).toEqual({ name: 'A', tax_id: '', address: '', logo: '' });
  });

  it('falls back to the empty record for malformed JSON', () => {
    localStorage.setItem(BUSINESS_KEY, '{oops');
    expect(readBusinessDetails()).toEqual(EMPTY_BUSINESS);
  });

  it('falls back to the empty record when storage cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readBusinessDetails()).toBe(EMPTY_BUSINESS);
  });

  it('a stored record that is not an object yields empty fields', () => {
    localStorage.setItem(BUSINESS_KEY, 'null');
    expect(readBusinessDetails()).toEqual(EMPTY_BUSINESS);
  });
});

describe('writeBusinessDetails', () => {
  it('stores the record and notifies subscribers', () => {
    const { result } = renderHook(() => useBusinessDetails());
    act(() => writeBusinessDetails({ name: 'חדש', tax_id: '', address: '', logo: '' }));
    expect(result.current.name).toBe('חדש');
    expect(JSON.parse(localStorage.getItem(BUSINESS_KEY)!).name).toBe('חדש');
  });

  it('throws when the browser refuses the write, so the screen can say so', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    expect(() => writeBusinessDetails(EMPTY_BUSINESS)).toThrow('full');
  });
});

describe('useBusinessDetails', () => {
  it('follows a storage event from another tab', () => {
    const { result } = renderHook(() => useBusinessDetails());
    localStorage.setItem(BUSINESS_KEY, JSON.stringify({ name: 'מטאב אחר' }));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: BUSINESS_KEY }));
    });
    expect(result.current.name).toBe('מטאב אחר');
  });

  it('ignores storage events for other keys', () => {
    const { result } = renderHook(() => useBusinessDetails());
    const before = result.current;
    localStorage.setItem(BUSINESS_KEY, JSON.stringify({ name: 'x' }));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'other' }));
    });
    expect(result.current).toBe(before);
  });

  it('unsubscribes on unmount', () => {
    const remove = vi.spyOn(window, 'removeEventListener');
    const { unmount } = renderHook(() => useBusinessDetails());
    unmount();
    expect(remove.mock.calls.some(([t]) => t === 'storage')).toBe(true);
  });
});

describe('isValidIsraeliId', () => {
  it('accepts known valid numbers, with or without separators and leading zeros', () => {
    expect(isValidIsraeliId('123456782')).toBe(true);
    expect(isValidIsraeliId('12345678-2')).toBe(true);
    expect(isValidIsraeliId(' 1234 5678 2 ')).toBe(true);
    expect(isValidIsraeliId('000000018')).toBe(true);
    // Numbers of 5 to 9 digits are zero-padded on the left: 00018 is 000000018.
    expect(isValidIsraeliId('00018')).toBe(true);
    expect(isValidIsraeliId('18')).toBe(false); // fewer than 5 digits is not an ID
  });
  it('rejects a bad check digit', () => {
    expect(isValidIsraeliId('123456789')).toBe(false);
  });
  it('rejects wrong lengths and non-digits', () => {
    expect(isValidIsraeliId('1234')).toBe(false);
    expect(isValidIsraeliId('1234567890')).toBe(false);
    expect(isValidIsraeliId('12345abcd')).toBe(false);
    expect(isValidIsraeliId('')).toBe(false);
  });
});

it('exposes the logo size limit used by the settings screen', () => {
  expect(LOGO_MAX_BYTES).toBe(300 * 1024);
});
