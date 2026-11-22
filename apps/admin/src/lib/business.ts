import { useSyncExternalStore } from 'react';

/**
 * Business details for document headers and PDFs (SET-2, EDT-7): name, logo, tax id, address.
 *
 * The API has no endpoint for these yet (`/tenant/*` covers shape, capabilities and rules only),
 * so they live in this browser's localStorage until the backend adds one. The settings screen
 * says so plainly. Read them anywhere with `useBusinessDetails()`.
 */
export type BusinessDetails = {
  name: string;
  tax_id: string;
  address: string;
  /** A data: URL (PNG / JPEG / SVG / WebP), or '' for none. */
  logo: string;
};

export const BUSINESS_KEY = 'pplus.business.v1';
export const EMPTY_BUSINESS: BusinessDetails = { name: '', tax_id: '', address: '', logo: '' };
/** Largest logo file accepted; it is kept in localStorage. */
export const LOGO_MAX_BYTES = 300 * 1024;

const listeners = new Set<() => void>();
let cache: { raw: string | null; value: BusinessDetails } | null = null;

export function readBusinessDetails(): BusinessDetails {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(BUSINESS_KEY);
  } catch {
    return EMPTY_BUSINESS;
  }
  if (cache && cache.raw === raw) return cache.value;
  let value = EMPTY_BUSINESS;
  if (raw) {
    try {
      const p = JSON.parse(raw) as Partial<BusinessDetails>;
      value = {
        name: typeof p.name === 'string' ? p.name : '',
        tax_id: typeof p.tax_id === 'string' ? p.tax_id : '',
        address: typeof p.address === 'string' ? p.address : '',
        logo: typeof p.logo === 'string' ? p.logo : '',
      };
    } catch {
      value = EMPTY_BUSINESS;
    }
  }
  cache = { raw, value };
  return value;
}

/** Throws when the browser refuses (storage full or blocked). */
export function writeBusinessDetails(v: BusinessDetails) {
  localStorage.setItem(BUSINESS_KEY, JSON.stringify(v));
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => {
    if (e.key === BUSINESS_KEY) l();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', onStorage);
  };
}

export function useBusinessDetails(): BusinessDetails {
  return useSyncExternalStore(subscribe, readBusinessDetails, () => EMPTY_BUSINESS);
}

/**
 * Israeli company / ID / licensed-dealer number: 9 digits with a Luhn-style check digit.
 * Shorter numbers are zero-padded on the left, as the Tax Authority does.
 */
export function isValidIsraeliId(v: string): boolean {
  const d = v.replace(/[\s-]/g, '');
  if (!/^\d{5,9}$/.test(d)) return false;
  const s = d.padStart(9, '0');
  const sum = [...s].reduce((acc, ch, i) => {
    const n = Number(ch) * ((i % 2) + 1);
    return acc + (n > 9 ? n - 9 : n);
  }, 0);
  return sum % 10 === 0;
}
