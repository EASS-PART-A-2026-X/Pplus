import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, unwrap, type Doc, type DocKind, type DocStatus, type DocSummary, type Item } from '@/api/client';
import { qk } from '@/api/hooks';
import { Chip, type Tone } from '@/components/ui';
import { DOC_STATUS } from '@/lib/labels';

const STATUS_TONE: Record<DocStatus, Tone> = { draft: 'draft', approved: 'approved', posted: 'posted', cancelled: 'neutral' };

export function StatusChip({ status }: { status: DocStatus }) {
  return (
    <Chip tone={STATUS_TONE[status]} icon={status === 'posted' ? <Check className="size-3.5" aria-hidden /> : undefined}>
      {DOC_STATUS[status]}
    </Chip>
  );
}

export const NEW_LABEL: Record<DocKind, string> = {
  receipt: 'קבלה חדשה',
  shipment: 'משלוח חדש',
  adjustment: 'התאמה חדשה',
  transfer: 'העברה חדשה',
};

type Page<T> = { items: T[]; next_cursor?: string | null };

export type DocListFilters = {
  kind: DocKind;
  status?: DocStatus;
  partner_id?: string;
  occurred_from?: string;
  occurred_to?: string;
  limit?: number;
};

/** The documents list with every server filter the API has (date range included). Same cache prefix as `useDocuments`. */
export function useDocList(filters: DocListFilters, enabled = true) {
  return useInfiniteQuery({
    queryKey: [...qk.docs, 'list', filters],
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      (await unwrap(
        api.GET('/api/v1/documents', {
          params: { query: { ...filters, cursor: pageParam, limit: filters.limit ?? 100 } },
        }),
      )) as Page<DocSummary>,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
}

/** One document, fetched only once `enabled` (a row scrolled into view). Shares the editor's cache entry. */
export function useDocDetail(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: qk.doc(id ?? ''),
    enabled: Boolean(id) && enabled,
    staleTime: 60_000,
    queryFn: () =>
      unwrap(api.GET('/api/v1/documents/{document_id}', { params: { path: { document_id: id! } } })) as Promise<Doc>,
  });
}

/** True once the element has come within 200 px of the viewport (stays true). */
export function useSeen<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !ref.current) return;
    if (typeof IntersectionObserver === 'undefined') return setSeen(true);
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: '200px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen] as const;
}

/** Exact barcode lookup (GET /items?barcode=), the scanner's source of truth. */
export async function itemByBarcode(code: string): Promise<Item | null> {
  const page = (await unwrap(api.GET('/api/v1/items', { params: { query: { barcode: code, limit: 5 } } }))) as Page<Item>;
  return page.items.find((i) => i.barcode === code) ?? null;
}
