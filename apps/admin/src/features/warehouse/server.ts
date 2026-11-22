/*
 * The floor plans on the server (docs/specs/warehouse-map-api.md, backlog W1/W8/W9): one plan per
 * warehouse, `GET/PUT /warehouses/{location_id}/layout` with an optimistic `version`.
 *
 * The map keeps working on its per-device copy (`pplus.warehouse.sites.v1`, before that
 * `pplus.warehouse.layout.v2`) while the tenant's `locations` capability is off. Once it is on,
 * the server is the record: the first visit moves the device's plan up (version 0 creates it).
 *
 * Conversions only change names and number types: the UI's Layout is metres as JS numbers, the
 * API sends decimal strings (and accepts strings), rounded here to the API's 3 places.
 */
import { useShape } from '@/api/hooks';
import { api, ApiError, unwrap, type Schemas } from '@/api/client';
import { DEFAULT_CAPACITY, type Fixture, type FixtureKind, type Layout, type Rot } from './model';

type PlanIn = Schemas['WarehousePlan-Input'];
type PlanOut = Schemas['WarehousePlan-Output'];

/** A fixture as stored: the UI fixture plus the server's `locked` flag, carried through edits. */
type StoredFixture = Fixture & { locked?: boolean };

const dec = (n: number) => String(Math.round(n * 1000) / 1000);
const n = (s: string | number) => Number(s);
/** The UI draws racks and furniture square to the walls: a half turn looks the same as none. */
const rot = (r: number): Rot => ((((r % 180) + 180) % 180) === 90 ? 90 : 0);

export function toPlan(l: Layout): PlanIn {
  return {
    width: dec(l.width),
    depth: dec(l.depth),
    slot_capacity: dec(l.slotCapacity),
    zones: l.zones.map((z) => ({ id: z.id, name: z.name, color: z.color, x: dec(z.x), z: dec(z.z), w: dec(z.w), d: dec(z.d) })),
    racks: l.racks.map((r) => ({
      id: r.id,
      code: r.code,
      zone_id: r.zoneId || null,
      kind: r.kind,
      x: dec(r.x),
      z: dec(r.z),
      rot: r.rot,
      bays: r.bays,
      levels: r.levels,
    })),
    docks: l.docks.map((d) => ({ id: d.id, label: d.label, x: dec(d.x) })),
    fixtures: ((l.fixtures ?? []) as StoredFixture[]).map((f) => ({
      id: f.id,
      kind: f.kind,
      x: dec(f.x),
      z: dec(f.z),
      rot: f.rot,
      label: f.label ?? null,
      locked: f.locked ?? false,
    })),
    assign: { ...l.assign },
  };
}

export function fromPlan(p: PlanOut): Layout {
  const fixtures: StoredFixture[] = (p.fixtures ?? []).map((f) => ({
    id: f.id,
    kind: f.kind as FixtureKind,
    x: n(f.x),
    z: n(f.z),
    rot: rot(f.rot),
    ...(f.label ? { label: f.label } : {}),
    ...(f.locked ? { locked: true } : {}),
  }));
  return {
    width: n(p.width),
    depth: n(p.depth),
    slotCapacity: n(p.slot_capacity) > 0 ? n(p.slot_capacity) : DEFAULT_CAPACITY,
    zones: (p.zones ?? []).map((z) => ({ id: z.id, name: z.name, color: z.color, x: n(z.x), z: n(z.z), w: n(z.w), d: n(z.d) })),
    racks: (p.racks ?? []).map((r) => ({
      id: r.id,
      code: r.code,
      zoneId: r.zone_id ?? '',
      kind: r.kind,
      x: n(r.x),
      z: n(r.z),
      rot: rot(r.rot),
      bays: r.bays,
      levels: r.levels,
    })),
    docks: (p.docks ?? []).map((d) => ({ id: d.id, label: d.label, x: n(d.x) })),
    fixtures,
    assign: { ...(p.assign ?? {}) },
  };
}

/** One warehouse as the server knows it. `version` 0 = no plan saved yet (`layout` null). */
export interface ServerSite {
  id: string;
  name: string;
  version: number;
  layout: Layout | null;
}

export async function fetchServerSites(): Promise<ServerSite[]> {
  const list = (await unwrap(api.GET('/api/v1/warehouses'))).items;
  return Promise.all(
    list.map(async (w): Promise<ServerSite> => {
      const base = { id: w.location.id, name: w.location.name };
      if (w.layout_version == null) return { ...base, version: 0, layout: null };
      try {
        const r = await unwrap(api.GET('/api/v1/warehouses/{location_id}/layout', { params: { path: { location_id: base.id } } }));
        return { ...base, version: r.version, layout: fromPlan(r.plan) };
      } catch (e) {
        // Saved in between, or removed again: treat it as "no plan yet".
        if (e instanceof ApiError && e.status === 404) return { ...base, version: 0, layout: null };
        throw e;
      }
    }),
  );
}

/** Saves a plan read at `version` (0 creates it); resolves to the new version. */
export async function putLayout(locationId: string, version: number, layout: Layout): Promise<number> {
  const r = await unwrap(
    api.PUT('/api/v1/warehouses/{location_id}/layout', {
      params: { path: { location_id: locationId }, header: { 'Idempotency-Key': crypto.randomUUID() } },
      body: { version, plan: toPlan(layout) },
    }),
  );
  return r.version;
}

export async function createWarehouse(name: string): Promise<{ id: string; name: string }> {
  const r = await unwrap(api.POST('/api/v1/locations', { body: { name } }));
  return { id: r.id, name: r.name };
}

export async function patchWarehouse(id: string, body: { name?: string; is_active?: boolean }) {
  await unwrap(api.PATCH('/api/v1/locations/{location_id}', { params: { path: { location_id: id } }, body }));
}

/** A save refused because someone else saved first: who and when, for the message. */
export function conflictOf(e: unknown): { version: number } | null {
  if (!(e instanceof ApiError) || e.code !== 'version.conflict') return null;
  const v = (e.problem as { current_version?: number } | null)?.current_version;
  return { version: typeof v === 'number' ? v : 0 };
}

export const errorText = (e: unknown) => (e instanceof ApiError ? e.userMessage : 'אין חיבור לשרת. נסו שוב בעוד רגע.');

/**
 * Where the plans live: on the server when the tenant has the `locations` capability, on this
 * device otherwise (and when the shape cannot be read). 'pending' until that is known.
 */
export function useStorageMode(): 'pending' | 'local' | 'server' {
  const q = useShape();
  if (q.isPending) return 'pending';
  return q.data?.capabilities.includes('locations') ? 'server' : 'local';
}

/** The warehouse last looked at, per device (the server keeps no "current warehouse"). */
const ACTIVE_KEY = 'pplus.warehouse.active.v1';
export function loadActive(): string | null {
  try {
    return localStorage.getItem(ACTIVE_KEY);
  } catch {
    return null;
  }
}
export function saveActive(id: string) {
  try {
    localStorage.setItem(ACTIVE_KEY, id);
  } catch {
    /* private window: the choice lasts for this visit */
  }
}
