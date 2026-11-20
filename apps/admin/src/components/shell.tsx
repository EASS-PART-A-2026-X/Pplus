import * as DM from '@radix-ui/react-dropdown-menu';
import {
  ArrowDownToLine,
  Building2,
  CalendarCheck2,
  ChevronsLeft,
  ChevronsRight,
  Factory,
  Menu,
  Package,
  Plus,
  Rows3,
  Rows4,
  ScrollText,
  Search,
  Settings,
  SlidersHorizontal,
  Truck,
  Warehouse,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useDocuments, useItems, useShape } from '@/api/hooks';
import { cx } from '@/lib/cx';
import { useDensity } from '@/lib/use-media';
import { GuideButton, GuideLayer } from '@/features/guide/guide';
import { CommandPalette } from './command-palette';
import { IconButton, Kbd } from './ui';

type NavItem = { to: string; label: string; icon: ReactNode; badge?: number; tone?: 'signal' | 'neutral' };

function useNav() {
  const shape = useShape().data;
  const drafts = useDocuments({ status: 'draft' });
  const low = useItems({ below_reorder_point: true });
  const draftBy = useMemo(() => {
    const m = { receipt: 0, shipment: 0, adjustment: 0, transfer: 0 };
    drafts.data?.pages.flatMap((p) => p.items).forEach((d) => (m[d.kind] += 1));
    return m;
  }, [drafts.data]);
  const work: NavItem[] = [
    { to: '/today', label: 'היום', icon: <CalendarCheck2 /> },
    { to: '/items', label: 'מוצרים', icon: <Package />, badge: low.data?.total, tone: 'signal' },
    { to: '/warehouse', label: 'מפת המחסן', icon: <Warehouse /> },
    { to: '/receipts', label: 'קבלות', icon: <ArrowDownToLine />, badge: draftBy.receipt },
    { to: '/shipments', label: 'משלוחים', icon: <Truck />, badge: draftBy.shipment },
    { to: '/adjustments', label: 'התאמות', icon: <SlidersHorizontal />, badge: draftBy.adjustment },
  ];
  const records: NavItem[] = [
    { to: '/moves', label: 'תנועות', icon: <ScrollText /> },
    { to: '/customers', label: 'לקוחות', icon: <Building2 /> },
    ...(shape?.capabilities.includes('suppliers') !== false
      ? [{ to: '/suppliers', label: 'ספקים', icon: <Factory /> }]
      : []),
    { to: '/settings', label: 'הגדרות', icon: <Settings /> },
  ];
  return { work, records };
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
  const [moreOpen, setMoreOpen] = useState(false);
  const nav = useNav();
  const location = useLocation();
  useShortcuts(() => setPaletteOpen(true));

  useEffect(() => {
    try {
      localStorage.setItem('pplus.sidebar', collapsed ? 'rail' : 'full');
    } catch {
      /* per-device convenience only */
    }
  }, [collapsed]);
  useEffect(() => setMoreOpen(false), [location.pathname]);

  return (
    <div className="flex min-h-dvh bg-paper">
      <a
        href="#main"
        className="sr-only z-50 rounded-s bg-ink px-3 py-2 text-white focus:not-sr-only focus:fixed focus:top-2 focus:start-2"
      >
        דלג לתוכן
      </a>
      {/* Sidebar on inline-start (right in RTL), mist, 248 px or a 64 px rail (02 §3). */}
      <aside
        className={cx(
          'no-print sticky top-0 hidden h-dvh shrink-0 flex-col border-e border-line bg-mist transition-[width] duration-200 md:flex',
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
          <NavGroup items={nav.work} collapsed={collapsed} />
          <div className="mx-3 my-3 border-t border-line" />
          <NavGroup items={nav.records} collapsed={collapsed} />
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

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar onSearch={() => setPaletteOpen(true)} />
        <main id="main" className="min-w-0 flex-1 px-4 pt-6 pb-28 sm:px-6 md:px-8 md:pb-12 lg:px-10">
          <Outlet />
        </main>
      </div>

      <MobileTabs onMore={() => setMoreOpen(true)} />
      {moreOpen && <MobileMore nav={[...nav.work, ...nav.records]} onClose={() => setMoreOpen(false)} />}
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <GuideLayer />
    </div>
  );
}

function NavGroup({ items, collapsed }: { items: NavItem[]; collapsed: boolean }) {
  return (
    <ul className="space-y-0.5">
      {items.map((it) => (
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
                    aria-label={it.tone === 'signal' ? `${it.badge} מתחת לנקודת הזמנה` : `${it.badge} טיוטות`}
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
  );
}

function TopBar({ onSearch }: { onSearch: () => void }) {
  const navigate = useNavigate();
  const [density, setDensity] = useDensity();
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);
  return (
    <header className="no-print sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-line bg-paper/95 px-4 backdrop-blur sm:px-6 md:px-8 lg:px-10">
      <div className="flex items-center gap-2 md:hidden">
        <Logo />
      </div>
      <button
        type="button"
        onClick={onSearch}
        className="group flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-s border border-control bg-paper px-3 text-start text-[14px] text-ink-3 transition-colors hover:border-ink-2 md:max-w-[460px]"
      >
        <Search className="size-4 shrink-0 text-ink-2" aria-hidden />
        <span className="flex-1 truncate">חיפוש מוצר, מק״ט, מסמך או פעולה</span>
        <span dir="ltr" className="hidden items-center gap-1 sm:flex">
          <Kbd>{isMac ? '⌘' : 'Ctrl'}</Kbd>
          <Kbd>K</Kbd>
        </span>
      </button>
      <div className="ms-auto flex items-center gap-2">
        <GuideButton />
        <span className="hidden lg:block">
          <IconButton
            label={density === 'compact' ? 'שורות רגילות' : 'שורות צפופות: יותר שורות במסך'}
            aria-pressed={density === 'compact'}
            onClick={() => setDensity(density === 'compact' ? 'comfortable' : 'compact')}
          >
            {density === 'compact' ? <Rows4 className="size-[18px]" /> : <Rows3 className="size-[18px]" />}
          </IconButton>
        </span>
        <DM.Root>
          <DM.Trigger asChild>
            <button
              type="button"
              className="inline-flex h-10 items-center gap-2 rounded-s bg-bag px-3 text-[14px] font-medium text-white transition-colors hover:bg-bag-hover sm:px-4"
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
                ['מוצר', '/items/new', 'I', <Package key="i" />],
              ].map(([label, to, key, icon]) => (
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
        <div
          className="hidden h-10 items-center gap-2 rounded-s px-2 text-[13px] text-ink-2 lg:flex"
          title="AUTH_MODE=dev: כל הבקשות פועלות בשם משתמש ה-seed. כניסה עם סיסמה ו-2FA מגיעה עם מצב session."
        >
          <span className="flex size-8 items-center justify-center rounded-full bg-mist text-[13px] font-semibold text-ink">
            A
          </span>
          <span className="leading-tight">
            <span className="block text-ink">Admin</span>
            <span className="block text-[11.5px] text-ink-3">מצב פיתוח</span>
          </span>
        </div>
      </div>
    </header>
  );
}

/** Below 768 px: four tabs, the third opens a new receipt (02 §3, §10). */
function MobileTabs({ onMore }: { onMore: () => void }) {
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
          className={({ isActive }) => cx(tab, isActive ? 'text-bag' : 'text-ink-2')}
        >
          {icon}
          {label}
        </NavLink>
      ))}
      <button type="button" onClick={onMore} className={cx(tab, 'text-ink-2')}>
        <Menu />
        עוד
      </button>
    </nav>
  );
}

function MobileMore({ nav, onClose }: { nav: NavItem[]; onClose: () => void }) {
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
        <ul className="grid grid-cols-3 gap-2">
          {nav.map((it) => (
            <li key={it.to}>
              <NavLink
                to={it.to}
                className={({ isActive }) =>
                  cx(
                    'relative flex h-20 flex-col items-center justify-center gap-1.5 rounded-m border text-[13px] [&_svg]:size-6 [&_svg]:stroke-[1.75]',
                    isActive ? 'border-bag bg-bag-tint text-bag' : 'border-line text-ink',
                  )
                }
              >
                {it.icon}
                {it.label}
                {!!it.badge && (
                  <span className="tnum absolute top-2 end-2 rounded-s bg-signal-tint px-1.5 text-[11px] font-semibold text-signal">
                    {it.badge}
                  </span>
                )}
              </NavLink>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function Logo() {
  return (
    <svg viewBox="0 0 32 32" className="size-8 shrink-0" aria-hidden>
      <rect width="32" height="32" rx="6" fill="var(--color-bag)" />
      <path d="M10 8h7.5a5.5 5.5 0 0 1 0 11H14v5h-4z" fill="#fff" />
      <path d="M14 12v3h3.3a1.5 1.5 0 0 0 0-3z" fill="var(--color-bag)" />
      <path d="M18 19h3v-3h2v3h3v2h-3v3h-2v-3h-3z" fill="#fff" />
    </svg>
  );
}

/** ⌘K / Ctrl+K palette; "/" focuses the page filter; N then R/S/A/I creates (02 §13). */
function useShortcuts(openPalette: () => void) {
  const navigate = useNavigate();
  useEffect(() => {
    let pendingN = 0;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openPalette();
        return;
      }
      const el = e.target as HTMLElement;
      if (el.closest('input,textarea,select,[contenteditable=true],[role=dialog]') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '/') {
        const f = document.querySelector<HTMLInputElement>('[data-page-filter]');
        if (f) {
          e.preventDefault();
          f.focus();
          f.select();
        }
        return;
      }
      const k = e.code.replace('Key', '').toLowerCase();
      if (k === 'n') {
        pendingN = Date.now();
        return;
      }
      if (Date.now() - pendingN < 1200) {
        const to = { r: '/receipts/new', s: '/shipments/new', a: '/adjustments/new', i: '/items/new' }[k];
        pendingN = 0;
        if (to) {
          e.preventDefault();
          navigate(to);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, openPalette]);
}
