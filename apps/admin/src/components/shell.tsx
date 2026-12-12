import * as DM from '@radix-ui/react-dropdown-menu';
import {
  ArrowDownToLine,
  ArrowLeftRight,
  Building2,
  CalendarCheck2,
  ChevronsLeft,
  ChevronsRight,
  Factory,
  Menu,
  Package,
  Plus,
  ScrollText,
  Search,
  Settings,
  SlidersHorizontal,
  Truck,
  Warehouse,
  X,
} from 'lucide-react';
import { sceneHost } from '@/features/warehouse/scene-host';
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useDocuments, useItems } from '@/api/hooks';
import { usePathEnabled } from '@/lib/capability-gate';
import { useImportLocalBusiness } from '@/lib/business';
import { cx } from '@/lib/cx';
import { useIsFocusMode } from '@/lib/focus-mode';
import { pushRecent } from '@/lib/recent';
import { GuideButton, GuideLayer } from '@/features/guide/guide';
import { MoreSheet, TabBadge } from '@/features/shell/mobile-nav';
import { OfflineBanner } from '@/features/shell/offline-banner';
import { AssistantLauncher } from '@/features/assistant/launcher';
import { CommandPalette } from './command-palette';
import { NotificationsBell } from './notifications';
import { ShortcutsDialog, useGlobalShortcuts } from './shortcuts';
import { Kbd } from './ui';
import { DevStrip, UserMenu } from './user-menu';
import { DemoFlagsDrawer } from '@/features/demo-flags/drawer';

// The chat panel (and its data hooks) load on the first open, not with every page.
const AssistantPanel = lazy(() => import('@/features/assistant/panel').then((m) => ({ default: m.AssistantPanel })));

type NavItem = {
  to: string;
  label: string;
  icon: ReactNode;
  badge?: number;
  /** signal = a warning (orange); neutral = a count of open work. */
  tone?: 'signal' | 'neutral';
  /** Spoken name of the number. */
  badgeLabel?: string;
  /** Shown on hover: what the number counts, in a sentence. */
  badgeTitle?: string;
};
type NavGroupDef = { id: string; label?: string; items: NavItem[] };

const draftsText = (n: number) => (n === 1 ? 'טיוטה אחת פתוחה' : `${n} טיוטות פתוחות`);

function useNav(): NavGroupDef[] {
  const enabled = usePathEnabled();
  const drafts = useDocuments({ status: 'draft' });
  const low = useItems({ below_reorder_point: true });
  const draftBy = useMemo(() => {
    const m = { receipt: 0, shipment: 0, adjustment: 0, transfer: 0 };
    drafts.data?.pages.flatMap((p) => p.items).forEach((d) => (m[d.kind] += 1));
    return m;
  }, [drafts.data]);
  const lowN = low.data?.total ?? 0;
  const doc = (to: string, label: string, icon: ReactNode, n: number): NavItem => ({
    to,
    label,
    icon,
    badge: n,
    tone: 'neutral',
    badgeLabel: `${n} טיוטות`,
    badgeTitle: draftsText(n),
  });
  // G-11: the everyday screens, then "פעולות" (documents) and "רשומות" (history and partners), settings last.
  return [
    {
      id: 'main',
      items: [
        { to: '/today', label: 'היום', icon: <CalendarCheck2 /> },
        {
          to: '/items',
          label: 'מוצרים',
          icon: <Package />,
          badge: lowN,
          tone: 'signal',
          badgeLabel: `${lowN} מתחת לנקודת הזמנה`,
          badgeTitle: lowN === 1 ? 'מוצר אחד מתחת לנקודת הזמנה' : `${lowN} מוצרים מתחת לנקודת הזמנה`,
        },
        { to: '/warehouse', label: 'מפת המחסן', icon: <Warehouse /> },
      ],
    },
    {
      id: 'docs',
      label: 'פעולות',
      items: [
        doc('/receipts', 'קבלות', <ArrowDownToLine />, draftBy.receipt),
        doc('/shipments', 'משלוחים', <Truck />, draftBy.shipment),
        doc('/adjustments', 'התאמות', <SlidersHorizontal />, draftBy.adjustment),
        ...(enabled('/transfers') ? [doc('/transfers', 'העברות', <ArrowLeftRight />, draftBy.transfer)] : []),
      ],
    },
    {
      id: 'records',
      label: 'רשומות',
      items: [
        { to: '/moves', label: 'תנועות', icon: <ScrollText /> },
        { to: '/customers', label: 'לקוחות', icon: <Building2 /> },
        ...(enabled('/suppliers') ? [{ to: '/suppliers', label: 'ספקים', icon: <Factory /> }] : []),
      ],
    },
    { id: 'system', items: [{ to: '/settings', label: 'הגדרות', icon: <Settings /> }] },
  ];
}

function readCollapsed() {
  try {
    return localStorage.getItem('pplus.sidebar') === 'rail';
  } catch {
    return false;
  }
}

export function Shell() {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  // Once opened, the panel stays mounted (hidden) so a turn in flight survives closing it.
  const [assistantEver, setAssistantEver] = useState(false);
  if (assistantOpen && !assistantEver) setAssistantEver(true);
  const focusMode = useIsFocusMode();
  // Business details this browser kept before phase B1 go to the server once.
  useImportLocalBusiness();
  const nav = useNav();
  const location = useLocation();
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  const openHelp = useCallback(() => setHelpOpen(true), []);
  const toggleAssistant = useCallback(() => setAssistantOpen((o) => !o), []);
  useGlobalShortcuts({ openPalette, openHelp, toggleAssistant });

  useEffect(() => {
    try {
      localStorage.setItem('pplus.sidebar', collapsed ? 'rail' : 'full');
    } catch {
      /* per-device convenience only */
    }
  }, [collapsed]);
  useEffect(() => setMoreOpen(false), [location.pathname]);
  // Recent pages (palette, 404). The page has rendered by now, so a 404 page is already in the DOM.
  useEffect(() => {
    if (!document.querySelector('[data-not-found]')) pushRecent(location.pathname);
  }, [location.pathname]);

  return (
    <div className="flex min-h-dvh bg-paper">
      <a
        href="#main"
        className="sr-only z-50 rounded-s bg-ink px-3 py-2 text-paper focus:not-sr-only focus:fixed focus:top-2 focus:start-2"
      >
        דלג לתוכן
      </a>
      {/* Sidebar on inline-start (right in RTL), mist, 248 px or a 64 px rail (02 §3). Sticky at full window height. */}
      <aside
        className={cx(
          'no-print sticky top-0 hidden h-dvh shrink-0 flex-col self-start border-e border-line bg-mist transition-[width] duration-200 md:flex',
          collapsed ? 'w-16' : 'w-[248px]',
        )}
        aria-label="ניווט ראשי"
      >
        <div className={cx('flex h-16 items-center gap-2.5 px-4', collapsed && 'justify-center px-0')}>
          <Logo />
          {!collapsed && (
            <div className="leading-tight">
              <div className="text-[16px] font-semibold tracking-normal text-ink">Pplus</div>
              <div className="text-[12px] text-ink-2">ניהול מלאי</div>
            </div>
          )}
        </div>
        <nav className="flex-1 overflow-y-auto px-2 pb-4">
          {nav.map((g, i) => (
            <NavGroup key={g.id} group={g} first={i === 0} collapsed={collapsed} />
          ))}
        </nav>
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          className="flex h-12 items-center gap-2 border-t border-line px-5 text-[13px] text-ink-2 hover:text-ink"
          aria-label={collapsed ? 'הרחב תפריט' : 'כווץ לסרגל סמלים'}
        >
          {collapsed ? <ChevronsLeft className="size-4" /> : <ChevronsRight className="size-4" />}
          {!collapsed && 'כווץ'}
        </button>
      </aside>

      <div className={cx('flex min-w-0 flex-1 flex-col', assistantOpen && 'lg:me-[400px]')}>
        <TopBar onSearch={openPalette} onShortcuts={openHelp} onAssistant={toggleAssistant} assistantOpen={assistantOpen} />
        <OfflineBanner />
        <main id="main" className="min-w-0 flex-1 px-4 pt-6 pb-40 sm:px-6 md:px-8 md:pb-12 lg:px-10">
          <Outlet />
        </main>
      </div>

      {/* EDT-6: a document being edited is a focused task screen; the tabs step back. */}
      {!focusMode && <MobileTabs onMore={() => setMoreOpen(true)} nav={nav} />}
      {moreOpen && <MobileMore groups={nav} onClose={() => setMoreOpen(false)} />}
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} onShortcuts={openHelp} />
      <ShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
      <GuideLayer />
      {!focusMode && !assistantOpen && <AssistantLauncher variant="floating" onClick={toggleAssistant} open={assistantOpen} />}
      {(assistantEver) && (
        <Suspense fallback={null}>
          <AssistantPanel open={assistantOpen} onOpenChange={setAssistantOpen} />
        </Suspense>
      )}
      <DevStrip />
      <DemoFlagsDrawer />
      <SceneParking />
    </div>
  );
}

/** One hidden element, outside the routed screens, where the shared warehouse canvas waits. */
function SceneParking() {
  return (
    <div
      hidden
      ref={(el) => {
        if (el && !el.contains(sceneHost.parking)) el.appendChild(sceneHost.parking);
      }}
    />
  );
}

function NavGroup({ group, first, collapsed }: { group: NavGroupDef; first: boolean; collapsed: boolean }) {
  if (!group.items.length) return null;
  const headId = `nav-${group.id}`;
  const labelled = !!group.label && !collapsed;
  return (
    <div className={cx(!first && (labelled ? 'mt-4' : 'mx-1 mt-3 border-t border-line pt-3'))}>
      {labelled && (
        <div id={headId} className="px-3 pb-1 text-[12px] font-medium text-ink-2">
          {group.label}
        </div>
      )}
      <ul className="space-y-0.5" aria-labelledby={labelled ? headId : undefined}>
        {group.items.map((it) => (
          <li key={it.to}>
            <NavLink
              to={it.to}
              title={collapsed ? it.label : undefined}
              className={({ isActive }) =>
                cx(
                  'group relative flex h-10 items-center gap-3 rounded-s px-3 text-[14px] transition-colors',
                  '[&_svg]:size-[19px] [&_svg]:shrink-0 [&_svg]:stroke-[1.75]',
                  collapsed && 'justify-center px-0',
                  isActive
                    ? 'bg-paper font-semibold text-ink shadow-[inset_0_0_0_1px_var(--color-line)] [&_svg]:text-bag'
                    : 'text-ink-2 hover:bg-paper/60 hover:text-ink',
                )
              }
            >
              {({ isActive }) => (
                <>
                  {isActive && <span className="absolute inset-y-2 start-0 w-[3px] rounded-e-full bg-bag" aria-hidden />}
                  {it.icon}
                  {!collapsed && <span className="flex-1">{it.label}</span>}
                  {!!it.badge && (
                    <span
                      className={cx(
                        'tnum inline-flex h-5 min-w-5 items-center justify-center rounded-s px-1.5 text-[11.5px] font-semibold',
                        it.tone === 'signal' ? 'bg-signal-tint text-signal' : 'bg-paper text-ink-2 ring-1 ring-line',
                        collapsed && 'absolute top-1 end-1 h-4 min-w-4 px-1 text-[10px]',
                      )}
                      aria-label={it.badgeLabel}
                      title={it.badgeTitle}
                    >
                      {it.badge}
                    </span>
                  )}
                </>
              )}
            </NavLink>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TopBar({
  onSearch,
  onShortcuts,
  onAssistant,
  assistantOpen,
}: {
  onSearch: () => void;
  onShortcuts: () => void;
  onAssistant: () => void;
  assistantOpen: boolean;
}) {
  const navigate = useNavigate();
  const enabled = usePathEnabled();
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);
  return (
    <header className="no-print sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-line bg-paper/95 px-4 backdrop-blur sm:px-6 md:px-8 lg:px-10">
      {/* No logo on a phone: the search box needs the whole row for its hint. */}
      <button
        type="button"
        onClick={onSearch}
        className="group flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-s border border-control bg-paper px-3 text-start text-[14px] text-ink-2 transition-colors hover:border-ink-2 sm:h-10 md:max-w-[460px]"
      >
        <Search className="size-4 shrink-0 text-ink-2" aria-hidden />
        <span className="hidden flex-1 min-[400px]:max-sm:block">חיפוש מוצר או מק״ט</span>
        <span className="flex-1 min-[400px]:hidden">חיפוש מוצר</span>
        <span className="hidden flex-1 truncate sm:block">חיפוש מוצר, מק״ט, מסמך או פעולה</span>
        <span dir="ltr" aria-hidden className="hidden items-center gap-1 sm:flex">
          <Kbd>{isMac ? '⌘' : 'Ctrl'}</Kbd>
          <Kbd>K</Kbd>
        </span>
      </button>
      <div className="ms-auto flex items-center gap-1 sm:gap-2">
        <GuideButton />
        <AssistantLauncher variant="bar" onClick={onAssistant} open={assistantOpen} />
        <NotificationsBell />
        <DM.Root>
          <DM.Trigger asChild>
            <button
              type="button"
              className="inline-flex h-10 items-center gap-2 rounded-s bg-bag px-3 text-[14px] font-medium text-on-accent transition-colors hover:bg-bag-hover sm:px-4"
            >
              <Plus className="size-4" aria-hidden />
              <span className="hidden sm:inline">חדש</span>
              <span className="sr-only sm:hidden">צור מסמך חדש</span>
            </button>
          </DM.Trigger>
          <DM.Portal>
            <DM.Content
              align="end"
              sideOffset={6}
              className="anim-pop z-50 min-w-56 rounded-m border border-line bg-paper p-1 shadow-float"
            >
              {[
                ['קבלת סחורה', '/receipts/new', 'R', <ArrowDownToLine key="r" />],
                ['משלוח ללקוח', '/shipments/new', 'S', <Truck key="s" />],
                ['התאמת מלאי', '/adjustments/new', 'A', <SlidersHorizontal key="a" />],
                ['העברה בין מיקומים', '/transfers/new', 'T', <ArrowLeftRight key="t" />],
                ['מוצר', '/items/new', 'I', <Package key="i" />],
              ].filter(([, to]) => enabled(to as string)).map(([label, to, key, icon]) => (
                <DM.Item
                  key={to as string}
                  onSelect={() => navigate(to as string)}
                  className="flex h-10 cursor-pointer items-center gap-3 rounded-s px-3 text-[14px] text-ink outline-none data-[highlighted]:bg-mist [&_svg]:size-4 [&_svg]:text-ink-2"
                >
                  {icon}
                  <span className="flex-1">{label}</span>
                  <span dir="ltr" className="flex gap-1">
                    <Kbd>N</Kbd>
                    <Kbd>{key as string}</Kbd>
                  </span>
                </DM.Item>
              ))}
            </DM.Content>
          </DM.Portal>
        </DM.Root>
        <UserMenu onShortcuts={onShortcuts} />
      </div>
    </header>
  );
}

/** Below 768 px: four tabs, the third opens a new receipt (02 §3, §10). */
function MobileTabs({ onMore, nav }: { onMore: () => void; nav: NavGroupDef[] }) {
  const flat = nav.flatMap((g) => g.items);
  const lowN = flat.find((it) => it.to === '/items')?.badge ?? 0;
  const draftsN = flat.filter((it) => it.tone === 'neutral').reduce((n, it) => n + (it.badge ?? 0), 0);
  const tab = 'flex flex-1 flex-col items-center justify-center gap-1 text-[11.5px] font-medium [&_svg]:size-[22px] [&_svg]:stroke-[1.75]';
  return (
    <nav
      aria-label="ניווט"
      className="no-print fixed inset-x-0 bottom-0 z-30 flex h-[68px] border-t border-line bg-paper pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      {[
        ['/today', 'היום', <CalendarCheck2 key="t" />],
        ['/items', 'מוצרים', <Package key="i" />],
        ['/receipts/new', 'קבלה', <ArrowDownToLine key="r" />],
      ].map(([to, label, icon]) => (
        <NavLink
          key={to as string}
          to={to as string}
          className={({ isActive }) => cx(tab, 'relative', isActive ? 'text-bag' : 'text-ink-2')}
        >
          {icon}
          {label}
          {to === '/items' && (
            <TabBadge n={lowN} tone="signal" label={lowN === 1 ? 'מוצר אחד מתחת לנקודת הזמנה' : `${lowN} מוצרים מתחת לנקודת הזמנה`} />
          )}
        </NavLink>
      ))}
      <button type="button" onClick={onMore} className={cx(tab, 'relative text-ink-2')}>
        <Menu />
        עוד
        <TabBadge n={draftsN} tone="neutral" label={draftsText(draftsN)} />
      </button>
    </nav>
  );
}

function MobileMore({ groups, onClose }: { groups: NavGroupDef[]; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal aria-label="עוד">
      <button className="anim-fade absolute inset-0 bg-ink/25" aria-label="סגור" onClick={onClose} />
      <div className="anim-pop absolute inset-x-0 bottom-0 rounded-t-l bg-paper px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+16px)] shadow-float">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-title-s font-semibold">כל המסכים</span>
          <button onClick={onClose} className="flex size-11 items-center justify-center" aria-label="סגור">
            <X className="size-5" />
          </button>
        </div>
        <MoreSheet groups={groups} hide={['/today', '/items']} onClose={onClose} />
      </div>
    </div>
  );
}

export function Logo() {
  return (
    <svg viewBox="0 0 32 32" className="size-8 shrink-0" aria-hidden>
      <rect width="32" height="32" rx="6" fill="var(--color-bag)" />
      <path d="M10 8h7.5a5.5 5.5 0 0 1 0 11H14v5h-4z" fill="var(--color-on-accent)" />
      <path d="M14 12v3h3.3a1.5 1.5 0 0 0 0-3z" fill="var(--color-bag)" />
      <path d="M18 19h3v-3h2v3h3v2h-3v3h-2v-3h-3z" fill="var(--color-on-accent)" />
    </svg>
  );
}
