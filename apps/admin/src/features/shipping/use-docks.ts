import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, unwrap, type ApiError, type DockAssignment, type DockRow } from '@/api/client';
import { qk } from '@/api/hooks';
import type { Dock } from '@/features/warehouse/model';

export type { DockRow };

/** Which truck of an open shipment holds which ramp of the warehouse (backlog L1). */
export function useDocks(locationId: string | undefined) {
  return useQuery({
    queryKey: qk.docks(locationId ?? ''),
    enabled: Boolean(locationId),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    queryFn: (): Promise<DockRow[]> => unwrap(api.GET('/api/v1/docks', { params: { query: { location_id: locationId! } } })),
  });
}

interface TruckRef {
  documentId: string;
  vehicleId: string;
}

export interface AssignDockArgs extends TruckRef {
  locationId: string;
  /** A given dock claims exactly it; null lets the server take the first free of `candidates`. */
  dockId: string | null;
  candidates: string[];
}

/** Claims a dock (`409 dock.taken`, `422 dock.unknown`) or, with `dockId` null, the first free candidate. */
export function useAssignDock() {
  const qc = useQueryClient();
  return useMutation<DockAssignment, ApiError, AssignDockArgs>({
    mutationFn: (a) =>
      unwrap(
        api.PUT('/api/v1/documents/{document_id}/trucks/{vehicle_id}/dock', {
          params: { path: { document_id: a.documentId, vehicle_id: a.vehicleId }, header: { 'Idempotency-Key': crypto.randomUUID() } },
          body: { location_id: a.locationId, dock_id: a.dockId, candidates: a.candidates },
        }),
      ),
    onSettled: (_d, _e, a) => qc.invalidateQueries({ queryKey: qk.docks(a.locationId) }),
  });
}

/** Takes the truck off its dock; the dock list of every warehouse refetches. */
export function useUnassignDock() {
  const qc = useQueryClient();
  return useMutation<void, ApiError, TruckRef>({
    mutationFn: async (a) => {
      await unwrap(
        api.DELETE('/api/v1/documents/{document_id}/trucks/{vehicle_id}/dock', {
          params: { path: { document_id: a.documentId, vehicle_id: a.vehicleId }, header: { 'Idempotency-Key': crypto.randomUUID() } },
        }),
      );
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['docks'] }),
  });
}

/** Who stands at which dock. A truck whose dock the plan no longer has waits in staging, as does a null. */
export function dockOccupancy(rows: DockRow[], docks: Dock[]): { byDock: Map<string, DockRow>; staging: DockRow[] } {
  const known = new Set(docks.map((d) => d.id));
  const byDock = new Map<string, DockRow>();
  const staging: DockRow[] = [];
  for (const r of rows) {
    if (r.dock_id !== null && known.has(r.dock_id)) byDock.set(r.dock_id, r);
    else staging.push(r);
  }
  return { byDock, staging };
}
