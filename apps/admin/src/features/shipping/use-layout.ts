import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useLocations } from '@/api/hooks';
import type { Layout } from '@/features/warehouse/model';
import { fetchServerSites, loadActive, useStorageMode } from '@/features/warehouse/server';
import { activeSite, loadSites } from '@/features/warehouse/sites';
import { defaultLayout } from '@/features/warehouse/template';

export interface YardLayout {
  layout: Layout;
  name: string;
  /** Where the plan came from: the server, this device, or the sample (nothing saved yet). */
  source: 'server' | 'local' | 'template';
  /** The warehouse's location id: the server site's, or the tenant's default location for a local or sample plan. */
  locationId: string;
}

type Plan = Omit<YardLayout, 'locationId'> & { siteId: string | null };

/**
 * The warehouse the trucks load at: the same plan the map shows (`/warehouse`). On the server
 * when the tenant has the `locations` capability, otherwise this device's saved plan; the
 * warehouse last looked at on the map wins. With nothing saved yet, the map's sample plan.
 */
export function useYardLayout(): { data: YardLayout | undefined; isPending: boolean } {
  const locations = useLocations();
  const mode = useStorageMode();
  const q = useQuery({
    queryKey: ['warehouse', 'yard', mode],
    enabled: mode !== 'pending',
    staleTime: 60_000,
    queryFn: async (): Promise<Plan> => {
      if (mode === 'server') {
        const sites = await fetchServerSites();
        const want = loadActive();
        const site = sites.find((s) => s.id === want && s.layout) ?? sites.find((s) => s.layout);
        if (site?.layout) return { layout: site.layout, name: site.name, source: 'server', siteId: site.id };
      }
      const local = loadSites();
      if (local) {
        const site = activeSite(local);
        return { layout: site.layout, name: site.name, source: 'local', siteId: null };
      }
      return { layout: defaultLayout(), name: 'מחסן ראשי', source: 'template', siteId: null };
    },
  });
  const defaultId = locations.data?.find((l) => l.is_default)?.id;
  const data = useMemo((): YardLayout | undefined => {
    if (!q.data) return undefined;
    const { siteId, ...plan } = q.data;
    // '' only when the tenant has no default location: the dock queries stay off then.
    return { ...plan, locationId: siteId ?? defaultId ?? '' };
  }, [q.data, defaultId]);
  return { data, isPending: q.isPending || (q.data?.siteId == null && locations.isPending) };
}
