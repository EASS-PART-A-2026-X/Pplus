import * as D from '@radix-ui/react-dialog';
import { useQueryClient } from '@tanstack/react-query';
import { Command } from 'cmdk';
import {
  ArrowDownToLine,
  ArrowLeftRight,
  Building2,
  CalendarCheck2,
  CircleHelp,
  ClipboardCopy,
  Copy,
  Factory,
  FileText,
  History,
  Keyboard,
  Moon,
  Package,
  ScanBarcode,
  ScrollText,
  Settings,
  SlidersHorizontal,
  Stamp,
  Sun,
  Truck,
  Warehouse,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { matchPath, useLocation, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { qk, useAllItems, useCustomers, useDocuments, useLookups, useSuppliers } from '@/api/hooks';
import type { Doc, DocSummary, Item, ItemFull } from '@/api/client';
import { DOC_KIND, DOC_STATUS } from '@/lib/labels';
import { searchSettings } from '@/lib/settings-index';
import { fmtDate, fmtQty } from '@/lib/format';
import { useRecent } from '@/lib/recent';
import { useTheme } from '@/lib/theme';
import { BidiText } from './bidi';
import { KeyCombo, keysFor } from './shortcuts';
import { usePathEnabled } from '@/lib/capability-gate';

/* ── search engine (shared with the 404 page) ────────────────────────── */

export type NavAction = { label: string; to: string; icon: ReactNode; kw: string };

/** Screens and create actions. Keys come from the shortcut registry (G-6). */
export const NAV_ACTIONS: NavAction[] = [
  { label: 'קבלת סחורה חדשה', to: '/receipts/new', icon: <ArrowDownToLine />, kw: 'new receipt kabala' },
  { label: 'משלוח חדש', to: '/shipments/new', icon: <Truck />, kw: 'new shipment mishloah' },
  { label: 'התאמת מלאי', to: '/adjustments/new', icon: <SlidersHorizontal />, kw: 'adjust correction tikun' },
  { label: 'העברה חדשה', to: '/transfers/new', icon: <ArrowLeftRight />, kw: 'new transfer move haavara' },
  { label: 'מוצר חדש', to: '/items/new', icon: <Package />, kw: 'new item product' },
  { label: 'היום', to: '/today', icon: <CalendarCheck2 />, kw: 'today home' },
  { label: 'מפת המחסן', to: '/warehouse', icon: <Warehouse />, kw: 'warehouse map mapa' },
  { label: 'מוצרים', to: '/items', icon: <Package />, kw: 'items products catalog' },
  { label: 'קבלות', to: '/receipts', icon: <ArrowDownToLine />, kw: 'receipts list' },
  { label: 'משלוחים', to: '/shipments', icon: <Truck />, kw: 'shipments list' },
  { label: 'התאמות', to: '/adjustments', icon: <SlidersHorizontal />, kw: 'adjustments list' },
  { label: 'העברות', to: '/transfers', icon: <ArrowLeftRight />, kw: 'transfers list haavarot' },
  { label: 'תנועות מלאי', to: '/moves', icon: <ScrollText />, kw: 'ledger moves' },
  { label: 'לקוחות', to: '/customers', icon: <Building2 />, kw: 'customers' },
  { label: 'ספקים', to: '/suppliers', icon: <Factory />, kw: 'suppliers' },
  { label: 'הגדרות', to: '/settings', icon: <Settings />, kw: 'settings' },
  { label: 'מדריך למשתמש', to: '/settings/guide', icon: <CircleHelp />, kw: 'guide help tour madrich ezra' },
];

// cmdk's fuzzy filter on Hebrew is too loose; match tokens ourselves (name, SKU, barcode, spec "75x90").
const norm = (s: string) => s.toLowerCase().replace(/[×x*]/g, 'x').replace(/[״"׳']/g, '');
export const tokensOf = (q: string) => norm(q).split(/\s+/).filter(Boolean);

/** An exact barcode (or SKU) — the scanner case: jump straight to the item. */
export function exactItem(items: Item[], q: string): Item | undefined {
  const t = q.trim();
  if (t.length < 3) return undefined;
  return items.find((it) => it.barcode === t) ?? items.find((it) => it.sku.toLowerCase() === t.toLowerCase());
}

export function useSearch(q: string, docsEnabled: boolean) {
  const items = useAllItems().data;
  const docsQ = useDocuments({}, docsEnabled).data;
  const customers = useCustomers().data;
  const suppliers = useSuppliers().data;
  const look = useLookups();
  const enabled = usePathEnabled();
  const suppliersOn = enabled('/suppliers');
  const transfersOn = enabled('/transfers');
  return useMemo(() => {
    const tokens = tokensOf(q);
    const hit = (hay: string) => tokens.every((t) => norm(hay).includes(t));
    const allItems = items ?? [];
    const docs = docsQ?.pages.flatMap((p) => p.items) ?? [];
    const exact = exactItem(allItems, q);
    const itemHits = tokens.length
      ? allItems.filter((it) => hit(`${it.name_he} ${it.name_en ?? ''} ${it.sku} ${it.barcode ?? ''}`))
      : [];
    if (exact) itemHits.sort((a, b) => (a.id === exact.id ? -1 : b.id === exact.id ? 1 : 0));
    const docHits = tokens.length
      ? docs.filter((d) =>
          hit(`${d.display_number ?? ''} ${d.external_ref ?? ''} ${DOC_KIND[d.kind].one} ${look.partner.get(d.partner_id ?? '') ?? ''}`),
        )
      : [];
    const partnerHits = tokens.length
      ? [
          ...(customers ?? []).filter((c) => hit(c.name)).map((c) => ({ id: c.id, name: c.name, kind: 'customer' as const })),
          ...(suppliersOn ? (suppliers ?? []) : []).filter((s) => hit(s.name)).map((s) => ({ id: s.id, name: s.name, kind: 'supplier' as const })),
        ]
      : [];
    const actionHits = NAV_ACTIONS.filter((a) => enabled(a.to) && (!tokens.length || hit(`${a.label} ${a.kw}`)));
    // SET-3: single settings ("מע״מ", "ברקוד", "סיבת התאמה"), deep-linked to their row. The users
    // tab is only a placeholder until accounts exist, so it is left out (the settings nav hides it too).
    const settingHits = tokens.length
      ? searchSettings(q).filter((e) => e.tab !== 'users' && !NAV_ACTIONS.some((a) => a.label === e.label)).slice(0, 6)
      : [];
    return {
      tokens,
      settings: settingHits,
      exact,
      items: itemHits.slice(0, 8),
      docs: docHits.slice(0, 6),
      drafts: docs.filter((d) => d.status === 'draft').slice(0, 6),
      partners: partnerHits.slice(0, 5),
      actions: actionHits,
      look,
      allItems,
      allDocs: docs,
    };
  // `enabled` is rebuilt every render; the two flags it reads are the real dependencies.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, items, docsQ, customers, suppliers, look, suppliersOn, transfersOn]);
}

/* ── recent pages ─────────────────────────────────────────────────────── */

const STATIC_PAGES: Record<string, [string, ReactNode]> = {
  '/today': ['היום', <CalendarCheck2 key="t" />],
  '/warehouse': ['מפת המחסן', <Warehouse key="w" />],
  '/items': ['מוצרים', <Package key="i" />],
  '/items/new': ['מוצר חדש', <Package key="in" />],
  '/receipts': ['קבלות', <ArrowDownToLine key="r" />],
  '/receipts/new': ['קבלת סחורה חדשה', <ArrowDownToLine key="rn" />],
  '/shipments': ['משלוחים', <Truck key="s" />],
  '/shipments/new': ['משלוח חדש', <Truck key="sn" />],
  '/adjustments': ['התאמות', <SlidersHorizontal key="a" />],
  '/adjustments/new': ['התאמת מלאי חדשה', <SlidersHorizontal key="an" />],
  '/transfers': ['העברות', <ArrowLeftRight key="x" />],
  '/transfers/new': ['העברה חדשה', <ArrowLeftRight key="xn" />],
  '/moves': ['תנועות מלאי', <ScrollText key="m" />],
  '/customers': ['לקוחות', <Building2 key="c" />],
  '/suppliers': ['ספקים', <Factory key="p" />],
  '/settings': ['הגדרות', <Settings key="h" />],
  '/settings/guide': ['מדריך למשתמש', <CircleHelp key="g" />],
};

export type PageLabel = { label: string; sub?: string; icon: ReactNode };

/** Names a path for "recent pages": static screens by name, records by what they are. */
export function usePageLabeler() {
  const qc = useQueryClient();
  const items = useAllItems().data;
  const look = useLookups();
  return (path: string, docs: DocSummary[] = []): PageLabel | null => {
    const st = STATIC_PAGES[path];
    if (st) return { label: st[0], icon: st[1] };
    if (path.startsWith('/settings/')) return { label: 'הגדרות', icon: <Settings /> };
    const m = (p: string) => matchPath(p, path)?.params.id;
    const itemId = m('/items/:id');
    if (itemId) {
      const it = items?.find((x) => x.id === itemId) ?? qc.getQueryData<ItemFull>(qk.item(itemId));
      return it ? { label: it.name_he, sub: 'מוצר', icon: <Package /> } : null;
    }
    const docId = m('/documents/:id');
    if (docId) {
      const d = docs.find((x) => x.id === docId) ?? qc.getQueryData<Doc>(qk.doc(docId));
      return d
        ? { label: `${DOC_KIND[d.kind].one} ${d.display_number ?? 'טיוטה'}`, sub: DOC_STATUS[d.status], icon: <FileText /> }
        : null;
    }
    const cust = m('/customers/:id');
    if (cust) return look.partner.has(cust) ? { label: look.partner.get(cust)!, sub: 'לקוח', icon: <Building2 /> } : null;
    const sup = m('/suppliers/:id');
    if (sup) return look.partner.has(sup) ? { label: look.partner.get(sup)!, sub: 'ספק', icon: <Factory /> } : null;
    return null;
  };
}

/* ── contextual commands (PAL-2) ─────────────────────────────────────── */

type Cmd = { id: string; label: string; icon: ReactNode; hint?: string; run: () => void };

async function copy(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch {
    toast.error('ההעתקה נכשלה. סמן את הטקסט והעתק ידנית.');
  }
}

/** Clicks the page's own button with this label, so its confirm dialog and checks still apply. */
/** Clicks the page's enabled button marked `data-doc-action="<action>"` (stable, unlike its label). */
function clickPageAction(action: string): boolean {
  const btn = document.querySelector<HTMLButtonElement>(`main button[data-doc-action="${action}"]:not(:disabled)`);
  btn?.click();
  return !!btn;
}

function useContextCommands(go: (to: string) => void, close: () => void, items: Item[]): { title: string; cmds: Cmd[] } | null {
  const { pathname } = useLocation();
  const qc = useQueryClient();
  const itemId = matchPath('/items/:id', pathname)?.params.id;
  const docId = matchPath('/documents/:id', pathname)?.params.id;

  if (itemId && itemId !== 'new') {
    const it = items.find((x) => x.id === itemId) ?? qc.getQueryData<ItemFull>(qk.item(itemId));
    if (!it) return null;
    return {
      title: `במוצר הזה · ${it.name_he}`,
      cmds: [
        { id: 'receipt', label: 'קבלה למוצר הזה', icon: <ArrowDownToLine />, run: () => go(`/receipts/new?items=${it.id}`) },
        { id: 'shipment', label: 'משלוח למוצר הזה', icon: <Truck />, run: () => go(`/shipments/new?items=${it.id}`) },
        { id: 'adjust', label: 'תקן יתרה למוצר הזה', icon: <SlidersHorizontal />, run: () => go(`/adjustments/new?items=${it.id}`) },
        { id: 'moves', label: 'התנועות של המוצר', icon: <ScrollText />, run: () => go(`/moves?item=${it.id}`) },
        {
          id: 'sku',
          label: 'העתק מק״ט',
          hint: it.sku,
          icon: <ClipboardCopy />,
          run: () => {
            close();
            void copy(it.sku, `המק״ט ${it.sku} הועתק`);
          },
        },
        ...(it.barcode
          ? [
              {
                id: 'barcode',
                label: 'העתק ברקוד',
                hint: it.barcode,
                icon: <ScanBarcode />,
                run: () => {
                  close();
                  void copy(it.barcode!, `הברקוד ${it.barcode} הועתק`);
                },
              },
            ]
          : []),
      ],
    };
  }

  if (docId) {
    const d = qc.getQueryData<Doc>(qk.doc(docId));
    if (!d) return null;
    const meta = DOC_KIND[d.kind];
    const open = d.status === 'draft' || d.status === 'approved';
    const ids = [...new Set(d.lines.map((l) => l.item_id))];
    const cmds: Cmd[] = [];
    if (open)
      cmds.push({
        id: 'post',
        label: meta.post,
        icon: <Stamp />,
        run: () => {
          close();
          // After the palette has closed and given focus back, so the page's confirm dialog takes it.
          setTimeout(() => {
            if (!clickPageAction('post'))
              toast.error('אי אפשר לרשום עכשיו. בדוק את השורות בעמוד.');
          }, 50);
        },
      });
    if (d.kind !== 'transfer' && ids.length)
      cmds.push({
        id: 'dup',
        label: 'שכפל כטיוטה חדשה',
        hint: ids.length === 1 ? 'אותו מוצר' : `אותם ${ids.length} מוצרים`,
        icon: <Copy />,
        run: () => go(`${meta.path}/new?items=${ids.join(',')}`),
      });
    if (d.status === 'posted') cmds.push({ id: 'ledger', label: 'תנועות המלאי של המסמך', icon: <ScrollText />, run: () => go(`/moves?document=${d.id}`) });
    if (d.display_number) {
      const n = d.display_number;
      cmds.push({
        id: 'num',
        label: 'העתק מספר מסמך',
        hint: n,
        icon: <ClipboardCopy />,
        run: () => {
          close();
          void copy(n, `${n} הועתק`);
        },
      });
    }
    return { title: `במסמך הזה · ${meta.one} ${d.display_number ?? 'טיוטה'}`, cmds };
  }
  return null;
}

/* ── the palette ──────────────────────────────────────────────────────── */

const row =
  'flex min-h-11 cursor-pointer items-center gap-3 rounded-s px-3 py-2 text-[14px] text-ink outline-none data-[selected=true]:bg-mist [&>svg]:size-[18px] [&>svg]:shrink-0 [&>svg]:text-ink-2';
const group =
  '[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[12.5px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-ink-2';

function Hint({ to }: { to: string }) {
  const k = keysFor(to);
  return k ? (
    <span aria-hidden className="hidden sm:inline-flex">
      <KeyCombo keys={k.map((x) => [x])} compact />
    </span>
  ) : null;
}

/** Global search and commands (02 §3): items by name/SKU/barcode/spec, documents by number, partners, actions. */
export function CommandPalette({
  open,
  onOpenChange,
  onShortcuts,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onShortcuts?: () => void;
}) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [q, setQ] = useState('');
  const s = useSearch(q, open);
  const recent = useRecent();
  const label = usePageLabeler();
  const { theme, setPref } = useTheme();

  const close = () => {
    onOpenChange(false);
    setQ('');
  };
  const go = (to: string) => {
    close();
    navigate(to);
  };
  const ctx = useContextCommands(go, close, s.allItems);

  const recentRows = useMemo(
    () =>
      recent
        .filter((r) => r.path !== pathname)
        .map((r) => ({ path: r.path, l: label(r.path, s.allDocs) }))
        .filter((r): r is { path: string; l: PageLabel } => !!r.l)
        .slice(0, 5),
    // `label` is a fresh closure each render; it reads only s.allItems / s.look (listed) and the
    // route, so recomputing on those is sufficient.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [recent, pathname, s.allDocs, s.allItems, s.look],
  );

  const extra: Cmd[] = [
    ...(onShortcuts
      ? [
          {
            id: 'keys',
            label: 'קיצורי מקלדת',
            hint: '?',
            icon: <Keyboard />,
            run: () => {
              close();
              onShortcuts();
            },
          },
        ]
      : []),
    {
      id: 'theme',
      label: theme === 'dark' ? 'מעבר למצב בהיר' : 'מעבר למצב כהה',
      icon: theme === 'dark' ? <Sun /> : <Moon />,
      run: () => {
        setPref(theme === 'dark' ? 'light' : 'dark');
        close();
      },
    },
  ];
  const extraKw: Record<string, string> = { keys: 'shortcuts keyboard kitzurim', theme: 'dark light theme mode' };
  const tokenHit = (hay: string) => s.tokens.every((t) => norm(hay).includes(t));
  const extraHits = s.tokens.length ? extra.filter((c) => tokenHit(`${c.label} ${extraKw[c.id]}`)) : [];
  const ctxHits = ctx ? (s.tokens.length ? ctx.cmds.filter((c) => tokenHit(c.label)) : ctx.cmds) : [];

  return (
    <D.Root open={open} onOpenChange={(o) => (o ? onOpenChange(true) : close())}>
      <D.Portal>
        <D.Overlay className="anim-fade fixed inset-0 z-50 bg-ink/25" />
        <D.Content className="anim-pop fixed top-[10vh] left-1/2 z-50 w-[min(640px,calc(100vw-24px))] -translate-x-1/2 overflow-hidden rounded-m bg-paper shadow-float outline-none">
          <D.Title className="sr-only">חיפוש ופעולות</D.Title>
          <D.Description className="sr-only">חפש מוצר, מסמך, לקוח או פעולה</D.Description>
          <Command shouldFilter={false} loop label="חיפוש ופעולות">
            <Command.Input
              value={q}
              onValueChange={setQ}
              onKeyDown={(e) => {
                // A scanned barcode ends with Enter: open the item even if the list has not caught up yet.
                if (e.key === 'Enter' && s.exact && s.exact.barcode === q.trim()) {
                  e.preventDefault();
                  go(`/items/${s.exact.id}`);
                }
              }}
              placeholder="75×90, BAG-75, 7290000…, RCT-000012, עיריית…"
              className="h-14 w-full border-b border-line bg-paper px-5 text-[16px] text-ink outline-none placeholder:text-ink-2"
            />
            <Command.List className="max-h-[60vh] overflow-y-auto p-2">
              <Command.Empty className="px-3 py-6 text-[14px] text-ink-2">
                לא נמצא דבר עבור „{q}”. נסה מק״ט, ברקוד, מידה (75×90) או מספר מסמך.
              </Command.Empty>
              {ctx && ctxHits.length > 0 && (
                <Command.Group heading={ctx.title} className={group}>
                  {ctxHits.map((c) => (
                    <Command.Item key={c.id} value={`ctx-${c.id}`} onSelect={c.run} className={row}>
                      {c.icon}
                      <span className="flex-1">{c.label}</span>
                      {c.hint && (
                        <span aria-hidden className="ltr tnum text-[13px] text-ink-2">
                          {c.hint}
                        </span>
                      )}
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {s.items.length > 0 && (
                <Command.Group heading="מוצרים" className={group}>
                  {s.items.map((it) => (
                    <Command.Item key={it.id} value={`item-${it.id}`} onSelect={() => go(`/items/${it.id}`)} className={row}>
                      {s.exact?.id === it.id ? <ScanBarcode /> : <Package />}
                      <span className="min-w-0 flex-1 truncate">
                        <BidiText text={it.name_he} />
                        <span className="ltr ms-2 text-[12.5px] text-ink-2">{it.sku}</span>
                      </span>
                      {s.exact?.id === it.id && (
                        <span className="shrink-0 rounded-s bg-bag-tint px-1.5 py-0.5 text-[12px] font-medium text-bag">
                          {s.exact.barcode === q.trim() ? 'ברקוד מלא' : 'מק״ט מלא'}
                        </span>
                      )}
                      <span className="tnum shrink-0 text-[13px] text-ink-2">
                        זמין {fmtQty(it.stat.available_display, it.display_uom_code, true)}
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {s.docs.length > 0 && <DocGroup heading="מסמכים" docs={s.docs} look={s.look} go={go} />}
              {s.partners.length > 0 && (
                <Command.Group heading="לקוחות וספקים" className={group}>
                  {s.partners.map((p) => (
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
              {!s.tokens.length && recentRows.length > 0 && (
                <Command.Group heading="אחרונים" className={group}>
                  {recentRows.map(({ path, l }) => (
                    <Command.Item key={path} value={`r-${path}`} onSelect={() => go(path)} className={row}>
                      {l.icon}
                      <span className="min-w-0 flex-1 truncate">
                        <BidiText text={l.label} />
                      </span>
                      {l.sub && <span className="text-[13px] text-ink-2">{l.sub}</span>}
                      <History aria-hidden className="size-4 text-ink-2" />
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {!s.tokens.length && s.drafts.length > 0 && <DocGroup heading="טיוטות פתוחות" docs={s.drafts} look={s.look} go={go} />}
              {s.actions.length > 0 && (
                <Command.Group heading="פעולות ומסכים" className={group}>
                  {s.actions.map((a) => (
                    <Command.Item key={a.to} value={`a-${a.to}`} onSelect={() => go(a.to)} className={row}>
                      {a.icon}
                      <span className="flex-1">{a.label}</span>
                      <Hint to={a.to} />
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {s.settings.length > 0 && (
                <Command.Group heading="הגדרות" className={group}>
                  {s.settings.map((e) => (
                    <Command.Item key={e.id} value={`set-${e.id}`} onSelect={() => go(e.to)} className={row}>
                      <Settings />
                      <span className="flex-1">{e.label}</span>
                      <span className="text-[13px] text-ink-2">{e.tabLabel}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {(s.tokens.length ? extraHits : extra).length > 0 && (
                <Command.Group heading="כלים" className={group}>
                  {(s.tokens.length ? extraHits : extra).map((c) => (
                    <Command.Item key={c.id} value={`x-${c.id}`} onSelect={c.run} className={row}>
                      {c.icon}
                      <span className="flex-1">{c.label}</span>
                      {c.hint && (
                        <span aria-hidden className="hidden sm:inline-flex">
                          <KeyCombo keys={[[c.hint]]} />
                        </span>
                      )}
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

function DocGroup({
  heading,
  docs,
  look,
  go,
}: {
  heading: string;
  docs: DocSummary[];
  look: { partner: Map<string, string> };
  go: (to: string) => void;
}) {
  return (
    <Command.Group heading={heading} className={group}>
      {docs.map((d) => (
        <Command.Item key={d.id} value={`doc-${d.id}`} onSelect={() => go(`/documents/${d.id}`)} className={row}>
          <FileText />
          <span className="flex-1">
            {DOC_KIND[d.kind].one} <span className="ltr tnum">{d.display_number ?? 'טיוטה'}</span>
            {d.partner_id && <span className="text-ink-2"> · {look.partner.get(d.partner_id)}</span>}
          </span>
          <span className="text-[13px] text-ink-2">
            {DOC_STATUS[d.status]}, {fmtDate(d.occurred_at)}
          </span>
        </Command.Item>
      ))}
    </Command.Group>
  );
}
