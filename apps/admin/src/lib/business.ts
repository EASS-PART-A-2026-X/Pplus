import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { api, unwrap } from '@/api/client';
import { isValidIsraeliId } from './israeli-id';

export { isValidIsraeliId };

/**
 * Business details for document headers and PDFs (SET-2, EDT-7): name, tax id, address, logo.
 *
 * Name, tax id and address live on the server since phase B1 (`GET/PATCH /tenant/profile`,
 * backlog D3) and are shared by every user. The logo waits for a file store, so it stays in this
 * browser's localStorage (`pplus.business.v1`) and the settings screen says so. Values this browser
 * kept before B1 are sent to the server once (`useImportLocalBusiness`). Read everything with
 * `useBusinessDetails()`.
 */
export type BusinessDetails = {
  name: string;
  tax_id: string;
  address: string;
  /** A data: URL (PNG / JPEG / SVG / WebP), or '' for none. Per browser. */
  logo: string;
};

export type TenantProfile = { name_he: string; name_en: string | null; tax_id: string | null; address: string | null };

export const BUSINESS_KEY = 'pplus.business.v1';
export const EMPTY_BUSINESS: BusinessDetails = { name: '', tax_id: '', address: '', logo: '' };
/** Largest logo file accepted; it is kept in localStorage. */
export const LOGO_MAX_BYTES = 300 * 1024;

export const qkProfile = ['tenant', 'profile'] as const;

export const useTenantProfile = () =>
  useQuery({
    queryKey: qkProfile,
    queryFn: () => unwrap(api.GET('/api/v1/tenant/profile')) as Promise<TenantProfile>,
    staleTime: 5 * 60_000,
  });

/** PATCH the server fields. An empty name is not sent (the business always has one); empty tax id / address clear them. */
export async function saveProfile(v: Pick<BusinessDetails, 'name' | 'tax_id' | 'address'>): Promise<TenantProfile> {
  const tax = v.tax_id.replace(/[\s-]/g, '');
  const body = {
    ...(v.name.trim() ? { name_he: v.name.trim() } : {}),
    tax_id: tax ? tax.padStart(9, '0') : null,
    address: v.address.trim() || null,
  };
  return unwrap(api.PATCH('/api/v1/tenant/profile', { body: body as never })) as Promise<TenantProfile>;
}

/* ── the logo (and, before B1, everything) in this browser ───────────────── */

type Local = Partial<BusinessDetails>;
const listeners = new Set<() => void>();
let cache: { raw: string | null; value: Local } | null = null;

function readLocal(): Local {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(BUSINESS_KEY);
  } catch {
    return {};
  }
  if (cache && cache.raw === raw) return cache.value;
  let value: Local = {};
  try {
    const p = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    for (const k of ['name', 'tax_id', 'address', 'logo'] as const) if (typeof p[k] === 'string') value[k] = p[k];
  } catch {
    value = {};
  }
  cache = { raw, value };
  return value;
}

function writeLocal(v: Local) {
  const kept = Object.fromEntries(Object.entries(v).filter(([, x]) => x));
  if (Object.keys(kept).length) localStorage.setItem(BUSINESS_KEY, JSON.stringify(kept));
  else localStorage.removeItem(BUSINESS_KEY);
  listeners.forEach((l) => l());
}

/** Throws when the browser refuses (storage full or blocked). */
export function writeBusinessLogo(logo: string) {
  writeLocal({ ...readLocal(), logo });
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

const NONE: Local = {};
const useLocal = () => useSyncExternalStore(subscribe, readLocal, () => NONE);

export function useBusinessDetails(): BusinessDetails {
  const profile = useTenantProfile().data;
  const local = useLocal();
  return {
    name: profile?.name_he ?? '',
    tax_id: profile?.tax_id ?? '',
    address: profile?.address ?? '',
    logo: local.logo ?? '',
  };
}

let importStarted = false;

/**
 * Once per browser: name / tax id / address kept here before B1 go to the server, where the server
 * has none yet (a name is taken when it was set here), then leave the browser. The logo stays.
 */
export function useImportLocalBusiness() {
  const qc = useQueryClient();
  const profile = useTenantProfile().data;
  useEffect(() => {
    if (!profile || importStarted) return;
    const local = readLocal();
    if (!local.name && !local.tax_id && !local.address) return;
    importStarted = true;
    const next = {
      name: local.name?.trim() || profile.name_he,
      tax_id: profile.tax_id ?? (local.tax_id && isValidIsraeliId(local.tax_id) ? local.tax_id : ''),
      address: profile.address ?? local.address ?? '',
    };
    saveProfile(next)
      .then((p) => {
        qc.setQueryData(qkProfile, p);
        try {
          writeLocal({ logo: readLocal().logo });
        } catch {
          /* the fields stay here; the server already has them */
        }
      })
      .catch(() => {
        importStarted = false; // offline: try again on the next visit
      });
  }, [profile, qc]);
}
