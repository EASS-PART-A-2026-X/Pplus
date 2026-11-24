import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import type { Item as ApiItem } from '@/api/client';
import { useAllItems, useLocations } from '@/api/hooks';
import { num } from '@/lib/format';
import { stockState } from '@/lib/stock';
import { autoPlace, prune, type Item, type Layout, type StockMap } from './model';
import { defaultPack, useLooks, type Looks } from './looks';
import { fetchServerSites, loadActive, useStorageMode } from './server';
import { activeSite, loadSites, stockAcross } from './sites';
import { defaultLayout } from './template';

/** The map's view of an item, with its on-device look (colour, packaging) merged in. */
export const toModel = (it: ApiItem, looks: Looks): Item => ({
  id: it.id,
  sku: it.sku,
  name: it.name_he,
  unit: it.display_uom_code,
  onHand: num(it.stat.on_hand_display),
  low: stockState(it) !== 'ok',
  color: looks[it.id]?.color,
  pack: looks[it.id]?.pack ?? defaultPack(it.display_uom_code),
});

/** What a screen that shows the warehouse scene (without the map's own page) needs to fill it. */
export interface World {
  layout: Layout;
  stock: StockMap;
  items: Item[];
  lowIds: Set<string>;
  /** The warehouse the trucks load at. */
  locationId: string;
}

/**
 * The warehouse the map shows by default, read-only: the plan saved on the server (or on this device
 * before the tenant has warehouses), the stock poured over its slots. Null until it is known. The map
 * page keeps its own copy of this logic because it also edits the plan.
 */
export function useWorld(enabled = true): World | null {
  const mode = useStorageMode();
  const itemsQ = useAllItems();
  const locations = useLocations().data;
  const { looks } = useLooks();
  const server = mode === 'server';
  const sitesQ = useQuery({ queryKey: ['world', 'sites'], queryFn: fetchServerSites, enabled: enabled && server, staleTime: 60_000 });

  const items = useMemo<Item[]>(
    () =>
      (itemsQ.data ?? [])
        .filter((i) => i.is_active)
        .map((it) => toModel(it, looks)),
    [itemsQ.data, looks],
  );

  return useMemo(() => {
    if (!enabled || mode === 'pending' || !itemsQ.isSuccess) return null;
    const ids = new Set(items.map((i) => i.id));
    let id: string;
    let raw: Layout | null;
    if (server) {
      const list = sitesQ.data;
      if (!list?.length) return null;
      const remembered = loadActive();
      const site = list.find((w) => w.id === remembered && w.layout) ?? list.find((w) => w.layout) ?? list[0]!;
      id = site.id;
      raw = site.layout;
    } else {
      const sites = loadSites();
      id = locations?.find((l) => l.is_default)?.id ?? '';
      raw = sites ? activeSite(sites).layout : null;
    }
    if (!id) return null;
    const layout = prune(raw ?? autoPlace(defaultLayout(), items).layout, ids);
    const stock = stockAcross([{ id, name: '', layout }], items).get(id) ?? {};
    return { layout, stock, items, lowIds: new Set(items.filter((i) => i.low).map((i) => i.id)), locationId: id };
  }, [enabled, mode, server, sitesQ.data, itemsQ.isSuccess, items, locations]);
}
