import { ArrowRight, FileX, History, House, LayoutGrid, PackageX, Search, Signpost, UserX } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { Link, matchPath, useLocation, useNavigate } from 'react-router';
import { BidiText } from '@/components/bidi';
import { NAV_ACTIONS, usePageLabeler } from '@/components/command-palette';
import { Kbd } from '@/components/ui';
import { usePathEnabled } from '@/lib/capability-gate';
import { useMedia } from '@/lib/use-media';
import { forgetRecent, useRecent } from '@/lib/recent';
import { CodeToken, EdgeActions, EdgeScreen, PRIMARY, SECONDARY } from '@/features/shell/edge-screen';
import { NotFoundSuggestion, useSuggestedPath } from '@/features/shell/not-found-suggestion';

/** What kind of record a dead link pointed at, so the page can say so (NF-1). */
type Entity = 'item' | 'document' | 'customer' | 'supplier';
const ENTITY: Record<
  Entity,
  {
    title: string;
    text: string;
    list: string;
    listLabel: string;
    icon: ReactNode;
  }
> = {
  item: {
    title: 'המוצר לא נמצא',
    text: 'המוצר נמחק או לא קיים. ייתכן שהקישור ישן.',
    list: '/items',
    listLabel: 'לכל המוצרים',
    icon: <PackageX />,
  },
  document: {
    title: 'המסמך לא נמצא',
    text: 'המסמך נמחק או לא קיים. טיוטה שנמחקה לא נשמרת.',
    list: '/receipts',
    listLabel: 'לרשימת הקבלות',
    icon: <FileX />,
  },
  customer: {
    title: 'הלקוח לא נמצא',
    text: 'הלקוח נמחק או לא קיים.',
    list: '/customers',
    listLabel: 'לכל הלקוחות',
    icon: <UserX />,
  },
  supplier: {
    title: 'הספק לא נמצא',
    text: 'הספק נמחק או לא קיים.',
    list: '/suppliers',
    listLabel: 'לכל הספקים',
    icon: <UserX />,
  },
};

/** The screens people most often meant to reach, offered as one-tap tiles. */
const MAIN_SCREENS = ['/warehouse', '/items', '/receipts', '/shipments', '/moves', '/customers'];

export function entityOfPath(path: string): Entity | null {
  if (matchPath('/items/:id/*', path)) return 'item';
  if (matchPath('/documents/:id/*', path) || /^\/(receipts|shipments|adjustments)\/[^/]+/.test(path)) return 'document';
  if (matchPath('/customers/:id/*', path)) return 'customer';
  if (matchPath('/suppliers/:id/*', path)) return 'supplier';
  return null;
}

/** 404 for any unknown address. */
export function NotFound() {
  const { pathname } = useLocation();
  return <NotFoundView entity={entityOfPath(pathname)} />;
}

/**
 * The same page for a record that does not exist (a 404 from the API on /items/:id etc.). Pages
 * can render `<EntityNotFound entity="item" />` instead of a generic error.
 */
export function EntityNotFound({ entity }: { entity: Entity }) {
  return <NotFoundView entity={entity} />;
}

/** Opens the shell's search (the command palette) through its own shortcut, so there is one search, not two. */
function openSearch() {
  window.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'k',
      code: 'KeyK',
      ctrlKey: true,
      bubbles: true,
    }),
  );
}

function NotFoundView({ entity }: { entity: Entity | null }) {
  const { pathname, key } = useLocation();
  const navigate = useNavigate();
  const e = entity ? ENTITY[entity] : null;
  const suggestion = useSuggestedPath(pathname);
  // A "did you mean" card is the obvious next step; the home button steps back so they don't compete.
  const homeIsPrimary = !e && !suggestion;
  // An in-app previous screen exists (not a fresh tab opened on a dead link).
  const canGoBack = key !== 'default' || window.history.length > 1;
  const phone = !useMedia('(min-width: 640px)');
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);
  // A dead address is not a "recent page".
  useEffect(() => forgetRecent(pathname), [pathname]);

  return (
    <EdgeScreen
      data-not-found
      icon={e?.icon ?? <Signpost />}
      tone={e ? 'neutral' : 'bag'}
      eyebrow="שגיאה 404"
      title={e?.title ?? 'הדף לא נמצא'}
      lead={
        e?.text ??
        (suggestion
          ? 'אין מסך בכתובת הזו. נראה שנפלה טעות הקלדה; הנה המסך הקרוב ביותר.'
          : 'אין מסך בכתובת הזו. ייתכן שהקישור ישן, שנפלה טעות בהקלדה, או שהמסך שייך ליכולת שכבויה בהגדרות.')
      }
    >
      <p className="mt-3 flex max-w-full items-center gap-2 text-[13.5px] text-ink-2">
        <span className="shrink-0">הכתובת שנפתחה:</span>
        <CodeToken className="min-w-0">{pathname}</CodeToken>
      </p>
      {!e && <NotFoundSuggestion pathname={pathname} />}
      <EdgeActions>
        {e && (
          <Link to={e.list} className={PRIMARY}>
            {e.listLabel}
          </Link>
        )}
        <Link to="/today" className={homeIsPrimary ? PRIMARY : SECONDARY}>
          <House aria-hidden />
          חזרה להיום
        </Link>
        {canGoBack && (
          <button type="button" onClick={() => navigate(-1)} className={SECONDARY}>
            <ArrowRight aria-hidden />
            חזרה למסך הקודם
          </button>
        )}
        {/* Not on a phone: the top bar's search box sits right above. */}
        {!phone && (
          <button type="button" onClick={openSearch} className={SECONDARY} aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}>
            <Search aria-hidden />
            חיפוש
            <span dir="ltr" aria-hidden className="hidden items-center gap-1 sm:inline-flex">
              <Kbd>{isMac ? '⌘' : 'Ctrl'}</Kbd>
              <Kbd>K</Kbd>
            </span>
          </button>
        )}
      </EdgeActions>
      <div className="mt-12 w-full space-y-7 border-t border-line pt-8 text-start">
        <RecentPages exclude={pathname} />
        <MainScreens />
      </div>
    </EdgeScreen>
  );
}

function SectionHead({ id, icon, children }: { id: string; icon: ReactNode; children: ReactNode }) {
  return (
    <h2 id={id} className="mb-2.5 flex items-center gap-2 text-[14px] font-semibold text-ink [&>svg]:size-4 [&>svg]:text-ink-2">
      {icon}
      {children}
    </h2>
  );
}

function RecentPages({ exclude }: { exclude: string }) {
  const recent = useRecent();
  const label = usePageLabeler();
  const rows = recent
    .filter((r) => r.path !== exclude)
    .map((r) => ({ path: r.path, l: label(r.path) }))
    .filter((r) => r.l)
    .slice(0, 4);
  if (!rows.length) return null;
  return (
    <section aria-labelledby="nf-recent">
      <SectionHead id="nf-recent" icon={<History aria-hidden />}>
        עמודים אחרונים
      </SectionHead>
      <ul className="divide-y divide-line overflow-hidden rounded-m border border-line">
        {rows.map(({ path, l }) => (
          <li key={path}>
            <Link
              to={path}
              className="flex min-h-11 items-center gap-3 px-4 py-2 text-[14px] text-ink transition-colors hover:bg-mist [&>svg]:size-[18px] [&>svg]:shrink-0 [&>svg]:text-ink-2"
            >
              {l!.icon}
              <span className="min-w-0 flex-1 truncate">
                <BidiText text={l!.label} />
              </span>
              {l!.sub && <span className="text-[13px] text-ink-2">{l!.sub}</span>}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function MainScreens() {
  const enabled = usePathEnabled();
  const screens = MAIN_SCREENS.filter(enabled).flatMap((to) => NAV_ACTIONS.filter((a) => a.to === to));
  return (
    <section aria-labelledby="nf-screens">
      <SectionHead id="nf-screens" icon={<LayoutGrid aria-hidden />}>
        מסכים עיקריים
      </SectionHead>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {screens.map((a) => (
          <li key={a.to}>
            <Link
              to={a.to}
              className="flex h-12 items-center gap-2.5 rounded-m border border-line bg-paper px-3.5 text-[14px] font-medium text-ink transition-colors hover:border-control hover:bg-mist [&>svg]:size-[18px] [&>svg]:shrink-0 [&>svg]:text-bag"
            >
              {a.icon}
              <span className="truncate">{a.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
