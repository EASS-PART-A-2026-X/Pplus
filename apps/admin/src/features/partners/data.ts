import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { api, unwrap, type DocSummary } from '@/api/client';
import { qk, useLookups, useRecentMoves } from '@/api/hooks';
import { activityByPartner, cancelledDocs, deliveryDatesByPartner, flowsByPartner } from './stats';

export type PartnerKind = 'customer' | 'supplier';

/** The window of the list's count column and the detail page's figures (PRT-2, PRT-3). */
export const WINDOW_DAYS = 90;

type Page<T> = { items: T[]; next_cursor?: string | null };

async function allPages<T>(fetchPage: (cursor?: string) => Promise<Page<T>>, maxPages: number): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < maxPages; i++) {
    const page = await fetchPage(cursor);
    out.push(...page.items);
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  return out;
}

/**
 * Last delivery and deliveries in the last 90 days, per partner, for the lists: every posted
 * shipment (customers) or receipt (suppliers), newest 2,000. Reversed documents and their
 * reversals do not count (read off the last 90 days of moves).
 */
export function usePartnerActivity(kind: PartnerKind) {
  const docs = useQuery({
    queryKey: [...qk.docs, 'partner-activity', kind],
    queryFn: () =>
      allPages<DocSummary>(
        (cursor) =>
          unwrap(
            api.GET('/api/v1/documents', {
              params: { query: { kind: kind === 'customer' ? 'shipment' : 'receipt', status: 'posted', cursor, limit: 200 } },
            }),
          ) as Promise<Page<DocSummary>>,
        10,
      ),
    staleTime: 60_000,
  });
  const moves = useRecentMoves(WINDOW_DAYS);
  const { internal } = useLookups();
  const { map, dates, flows } = useMemo(() => {
    const mv = moves.data ?? [];
    const skip = cancelledDocs(mv);
    return {
      map: activityByPartner(docs.data ?? [], skip, WINDOW_DAYS),
      dates: deliveryDatesByPartner(docs.data ?? [], skip),
      // What each partner took (customers) or delivered (suppliers) in the window, per item.
      flows: flowsByPartner((docs.data ?? []).filter((d) => !skip.has(d.id)), mv, internal, kind === 'customer' ? 'out' : 'in'),
    };
  }, [docs.data, moves.data, internal, kind]);
  return { map, dates, flows, loading: docs.isLoading || moves.isLoading };
}

/** Every document of one partner (newest 2,000), newest first. */
export function usePartnerDocs(partnerId: string | undefined) {
  return useQuery({
    queryKey: [...qk.docs, 'partner', partnerId],
    enabled: Boolean(partnerId),
    queryFn: async () =>
      (
        await allPages<DocSummary>(
          (cursor) =>
            unwrap(
              api.GET('/api/v1/documents', { params: { query: { partner_id: partnerId, cursor, limit: 200 } } }),
            ) as Promise<Page<DocSummary>>,
          10,
        )
      ).sort((a, b) => b.occurred_at.localeCompare(a.occurred_at)),
  });
}
