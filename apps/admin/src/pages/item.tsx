import * as T from '@radix-ui/react-tabs';
import { useState } from 'react';
import { useParams } from 'react-router';
import { ApiError } from '@/api/client';
import { useCategories, useItem } from '@/api/hooks';
import { ErrorState, Skeleton } from '@/components/ui';
import { ScrollTabList } from '@/features/item/scroll-tab-list';
import { EntityNotFound } from '@/pages/not-found';
import { ItemHeader } from '@/features/item/item-header';
import { Kpis, StockTab } from '@/features/item/stock-moves';
import { HistoryTab, ReorderTab, SiteTab, SpecTab, UnitsTab } from '@/features/item/detail-tabs';
import { ItemFacts } from '@/features/item/item-facts';
import type { EditRequest } from '@/features/item/item-edit';

export function ItemPage() {
  const { id } = useParams();
  const { data: item, error, refetch } = useItem(id);
  const categories = useCategories().data ?? [];
  const [tab, setTab] = useState('stock');
  const [req, setReq] = useState<EditRequest | null>(null);

  if (error instanceof ApiError && error.status === 404) return <EntityNotFound entity="item" />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (!item)
    return (
      <div className="page space-y-4">
        <Skeleton className="h-10 w-96" />
        <Skeleton className="h-28" />
        <Skeleton className="h-72" />
      </div>
    );

  const cat = categories.find((c) => c.id === item.category_id);
  const editIn = (t: string, field: string) => {
    setTab(t);
    setReq({ tab: t, field, n: Date.now() });
  };
  const reqFor = (t: string) => (req?.tab === t ? req : null);

  return (
    <div className="page">
      <ItemHeader item={item} categoryName={cat?.name_he} onEdit={editIn} />

      <Kpis item={item} />

      <div
        key={item.id}
        className="mt-8 grid grid-cols-[minmax(0,1fr)] gap-8 xl:grid-cols-[minmax(0,1fr)_300px] 2xl:grid-cols-[minmax(0,1fr)_340px]"
      >
        <T.Root dir="rtl" value={tab} onValueChange={setTab} className="min-w-0">
          <ScrollTabList label="פרטי המוצר">
            {[
              ['stock', 'מלאי'],
              ['spec', 'מפרט'],
              ['units', 'יחידות מידה'],
              ['reorder', 'נקודת הזמנה'],
              ['site', 'אתר'],
              ['history', 'היסטוריה'],
            ].map(([v, l]) => (
              <T.Trigger
                key={v}
                value={v!}
                className="relative h-11 shrink-0 px-3 text-[14px] text-ink-2 transition-colors hover:text-ink data-[state=active]:font-semibold data-[state=active]:text-ink data-[state=active]:after:absolute data-[state=active]:after:inset-x-2 data-[state=active]:after:-bottom-px data-[state=active]:after:h-[3px] data-[state=active]:after:rounded-t-full data-[state=active]:after:bg-bag"
              >
                {l}
              </T.Trigger>
            ))}
          </ScrollTabList>
          <T.Content value="stock">
            <StockTab item={item} />
          </T.Content>
          <T.Content value="spec">
            <SpecTab item={item} request={reqFor('spec')} />
          </T.Content>
          <T.Content value="units">
            <UnitsTab item={item} request={reqFor('units')} />
          </T.Content>
          <T.Content value="reorder">
            <ReorderTab item={item} request={reqFor('reorder')} />
          </T.Content>
          <T.Content value="site">
            <SiteTab item={item} />
          </T.Content>
          <T.Content value="history">
            <HistoryTab item={item} />
          </T.Content>
        </T.Root>
        <ItemFacts item={item} onEdit={editIn} />
      </div>
    </div>
  );
}
