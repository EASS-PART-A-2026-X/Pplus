import * as D from '@radix-ui/react-dialog';
import { Command } from 'cmdk';
import {
  ArrowDownToLine,
  Building2,
  CalendarCheck2,
  CircleHelp,
  Factory,
  FileText,
  Package,
  ScrollText,
  Settings,
  SlidersHorizontal,
  Truck,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useAllItems, useCustomers, useDocuments, useLookups, useSuppliers } from '@/api/hooks';
import { DOC_KIND, DOC_STATUS } from '@/lib/labels';
import { fmtDate, fmtQty } from '@/lib/format';
import { BidiText } from './bidi';

/** Global search and commands (02 §3): items by name/SKU/barcode/spec, documents by number, partners, actions. */
export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const items = useAllItems().data ?? [];
  const docs = useDocuments({}, open).data?.pages.flatMap((p) => p.items) ?? [];
  const customers = useCustomers().data ?? [];
  const suppliers = useSuppliers().data ?? [];
  const look = useLookups();

  const go = (to: string) => {
    onOpenChange(false);
    setQ('');
    navigate(to);
  };

  const actions: [string, string, ReactNode, string][] = [
    ['קבלת סחורה חדשה', '/receipts/new', <ArrowDownToLine key="1" />, 'new receipt kabala'],
    ['משלוח חדש', '/shipments/new', <Truck key="2" />, 'new shipment mishloah'],
    ['התאמת מלאי', '/adjustments/new', <SlidersHorizontal key="3" />, 'adjust correction tikun'],
    ['מוצר חדש', '/items/new', <Package key="4" />, 'new item product'],
    ['היום', '/today', <CalendarCheck2 key="5" />, 'today home'],
    ['תנועות מלאי', '/moves', <ScrollText key="6" />, 'ledger moves'],
    ['לקוחות', '/customers', <Building2 key="7" />, 'customers'],
    ['ספקים', '/suppliers', <Factory key="8" />, 'suppliers'],
    ['הגדרות', '/settings', <Settings key="9" />, 'settings'],
    ['מדריך למשתמש', '/settings/guide', <CircleHelp key="10" />, 'guide help tour madrich ezra'],
  ];

  // cmdk's fuzzy filter on Hebrew is too loose; match tokens ourselves (name, SKU, barcode, spec "75x90").
  const norm = (s: string) => s.toLowerCase().replace(/[×x*]/g, 'x').replace(/[״"׳']/g, '');
  const tokens = norm(q).split(/\s+/).filter(Boolean);
  const hit = (hay: string) => tokens.every((t) => norm(hay).includes(t));

  const itemHits = useMemo(
    () =>
      tokens.length
        ? items.filter((it) => hit(`${it.name_he} ${it.name_en ?? ''} ${it.sku} ${it.barcode ?? ''}`)).slice(0, 8)
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [q, items],
  );
  const docHits = useMemo(() => {
    const list = tokens.length
      ? docs.filter((d) =>
          hit(`${d.display_number ?? ''} ${d.external_ref ?? ''} ${DOC_KIND[d.kind].one} ${look.partner.get(d.partner_id ?? '') ?? ''}`),
        )
      : docs.filter((d) => d.status === 'draft');
    return list.slice(0, 6);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, docs, look]);
  const partnerHits = tokens.length
    ? [
        ...customers.filter((c) => hit(c.name)).map((c) => ({ ...c, kind: 'customer' as const })),
        ...suppliers.filter((s) => hit(s.name)).map((s) => ({ ...s, kind: 'supplier' as const })),
      ].slice(0, 5)
    : [];
  const actionHits = actions.filter(([label, , , kw]) => !tokens.length || hit(`${label} ${kw}`));

  const row =
    'flex min-h-11 cursor-pointer items-center gap-3 rounded-s px-3 py-2 text-[14px] text-ink outline-none data-[selected=true]:bg-mist [&>svg]:size-[18px] [&>svg]:shrink-0 [&>svg]:text-ink-2';
  const group = '[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[12.5px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-ink-3';

  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="anim-fade fixed inset-0 z-50 bg-ink/25" />
        <D.Content className="anim-pop fixed top-[10vh] left-1/2 z-50 w-[min(640px,calc(100vw-24px))] -translate-x-1/2 overflow-hidden rounded-m bg-paper shadow-float outline-none">
          <D.Title className="sr-only">חיפוש ופעולות</D.Title>
          <D.Description className="sr-only">חפש מוצר, מסמך, לקוח או פעולה</D.Description>
          <Command shouldFilter={false} loop label="חיפוש ופעולות">
            <Command.Input
              value={q}
              onValueChange={setQ}
              placeholder="75×90, BAG-75, 7290000…, RCT-000012, עיריית…"
              className="h-14 w-full border-b border-line bg-paper px-5 text-[16px] outline-none placeholder:text-ink-3"
            />
            <Command.List className="max-h-[60vh] overflow-y-auto p-2">
              <Command.Empty className="px-3 py-6 text-[14px] text-ink-2">
                לא נמצא דבר עבור „{q}”. נסה מק״ט, ברקוד, מידה (75×90) או מספר מסמך.
              </Command.Empty>
              {itemHits.length > 0 && (
                <Command.Group heading="מוצרים" className={group}>
                  {itemHits.map((it) => (
                    <Command.Item key={it.id} value={`item-${it.id}`} onSelect={() => go(`/items/${it.id}`)} className={row}>
                      <Package />
                      <span className="min-w-0 flex-1 truncate">
                        <BidiText text={it.name_he} />
                      </span>
                      <span className="tnum text-[13px] text-ink-2">
                        זמין {fmtQty(it.stat.available_display, it.display_uom_code, true)}
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {docHits.length > 0 && (
                <Command.Group heading={tokens.length ? 'מסמכים' : 'טיוטות פתוחות'} className={group}>
                  {docHits.map((d) => (
                    <Command.Item key={d.id} value={`doc-${d.id}`} onSelect={() => go(`/documents/${d.id}`)} className={row}>
                      <FileText />
                      <span className="flex-1">
                        {DOC_KIND[d.kind].one}{' '}
                        <span className="ltr tnum">{d.display_number ?? 'טיוטה'}</span>
                        {d.partner_id && <span className="text-ink-2"> · {look.partner.get(d.partner_id)}</span>}
                      </span>
                      <span className="text-[13px] text-ink-2">
                        {DOC_STATUS[d.status]}, {fmtDate(d.occurred_at)}
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {partnerHits.length > 0 && (
                <Command.Group heading="לקוחות וספקים" className={group}>
                  {partnerHits.map((p) => (
                    <Command.Item
                      key={p.id}
                      value={`p-${p.id}`}
                      onSelect={() => go(`/${p.kind === 'customer' ? 'customers' : 'suppliers'}/${p.id}`)}
                      className={row}
                    >
                      {p.kind === 'customer' ? <Building2 /> : <Factory />}
                      <span className="flex-1">{p.name}</span>
                      <span className="text-[13px] text-ink-2">{p.kind === 'customer' ? 'לקוח' : 'ספק'}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {actionHits.length > 0 && (
                <Command.Group heading="פעולות ומסכים" className={group}>
                  {actionHits.map(([label, to, icon]) => (
                    <Command.Item key={to} value={`a-${to}`} onSelect={() => go(to)} className={row}>
                      {icon}
                      <span className="flex-1">{label}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
            </Command.List>
          </Command>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
