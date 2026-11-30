import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fake, fakeApiClient, setFixtures } from '@/test/fakeApi';
import { Providers } from '@/test/render';
import { BUSINESS_KEY, isValidIsraeliId, LOGO_MAX_BYTES, saveProfile, useBusinessDetails, useImportLocalBusiness, writeBusinessLogo } from './business';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

/*
 * Name, tax id and address come from the server (`/tenant/profile`, phase B1); the logo stays in
 * this browser. Values a browser kept before B1 are sent to the server once.
 */

beforeEach(() => {
  localStorage.clear();
  setFixtures({ profile: { name_he: 'פלסטיק פלוס', name_en: null, tax_id: '500250006', address: 'חולון' } });
});

describe('useBusinessDetails', () => {
  it('reads name, tax id and address from the server and the logo from this browser', async () => {
    writeBusinessLogo('data:image/png;base64,AAA');
    const { result } = renderHook(() => useBusinessDetails(), { wrapper: Providers });
    await waitFor(() => expect(result.current.name).toBe('פלסטיק פלוס'));
    expect(result.current).toEqual({ name: 'פלסטיק פלוס', tax_id: '500250006', address: 'חולון', logo: 'data:image/png;base64,AAA' });
  });

  it('follows a logo set later in this tab', async () => {
    const { result } = renderHook(() => useBusinessDetails(), { wrapper: Providers });
    await waitFor(() => expect(result.current.name).toBe('פלסטיק פלוס'));
    act(() => writeBusinessLogo('data:image/png;base64,BBB'));
    expect(result.current.logo).toBe('data:image/png;base64,BBB');
  });

  it('a logo the browser refuses to store throws, so the screen can say so', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('full');
    });
    expect(() => writeBusinessLogo('data:x')).toThrow('full');
    vi.restoreAllMocks();
  });
});

describe('saveProfile', () => {
  it('sends a trimmed name, a zero-padded tax id and clears empty fields', async () => {
    await saveProfile({ name: '  חדש  ', tax_id: '12345678-2', address: '  ' });
    expect(fake.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ name_he: 'חדש', tax_id: '123456782', address: null });
    await saveProfile({ name: ' ', tax_id: '18', address: 'רחוב' });
    // An empty name is never sent: the business always has one.
    expect(fake.calls.filter((c) => c.method === 'PATCH').at(-1)?.body).toEqual({ tax_id: '000000018', address: 'רחוב' });
  });
});

describe('useImportLocalBusiness', () => {
  it('sends the details kept here before B1 to the server once, then keeps only the logo here', async () => {
    setFixtures({ profile: { name_he: 'העסק', name_en: null, tax_id: null, address: null } });
    localStorage.setItem(BUSINESS_KEY, JSON.stringify({ name: 'מקומי', tax_id: '123456782', address: 'רחוב 1', logo: 'data:logo' }));
    renderHook(() => useImportLocalBusiness(), { wrapper: Providers });
    await waitFor(() => expect(fake.calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(fake.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ name_he: 'מקומי', tax_id: '123456782', address: 'רחוב 1' });
    await waitFor(() => expect(JSON.parse(localStorage.getItem(BUSINESS_KEY)!)).toEqual({ logo: 'data:logo' }));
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
