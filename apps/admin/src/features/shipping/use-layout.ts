import { useQuery } from '@tanstack/react-query';
import type { Layout } from '@/features/warehouse/model';
import { fetchServerSites, loadActive, useStorageMode } from '@/features/warehouse/server';
import { activeSite, loadSites } from '@/features/warehouse/sites';
import { defaultLayout } from '@/features/warehouse/template';

export interface YardLayout {
  layout: Layout;
  name: string;
  /** Where the plan came from: the server, this device, or the sample (nothing saved yet). */
  source: 'server' | 'local' | 'template';
}

/**
 * The warehouse the trucks load at: the same plan the map shows (`/warehouse`). On the server
 * when the tenant has the `locations` capability, otherwise this device's saved plan; the
 * warehouse last looked at on the map wins. With nothing saved yet, the map's sample plan.
 */
export function useYardLayout(): { data: YardLayout | undefined; isPending: boolean } {
  const mode = useStorageMode();
  const q = useQuery({
    queryKey: ['warehouse', 'yard', mode],
    enabled: mode !== 'pending',
    staleTime: 60_000,
    queryFn: async (): Promise<YardLayout> => {
      if (mode === 'server') {
        const sites = await fetchServerSites();
        const want = loadActive();
        const site = sites.find((s) => s.id === want && s.layout) ?? sites.find((s) => s.layout);
        if (site?.layout) return { layout: site.layout, name: site.name, source: 'server' };
      }
      const local = loadSites();
      if (local) {
        const site = activeSite(local);
        return { layout: site.layout, name: site.name, source: 'local' };
      }
      return { layout: defaultLayout(), name: 'מחסן ראשי', source: 'template' };
    },
  });
  return { data: q.data, isPending: q.isPending };
}
