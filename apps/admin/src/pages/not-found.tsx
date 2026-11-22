import { Building2, Factory, FileText, History, Package, Search } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, matchPath, useLocation } from 'react-router';
import { BidiText } from '@/components/bidi';
import { useSearch, usePageLabeler } from '@/components/command-palette';
import { DOC_KIND } from '@/lib/labels';
import { forgetRecent, useRecent } from '@/lib/recent';

/** What kind of record a dead link pointed at, so the page can say so (NF-1). */
type Entity = 'item' | 'document' | 'customer' | 'supplier';
const ENTITY: Record<Entity, { title: string; text: string; list: string; listLabel: string }> = {
  item: { title: 'המוצר לא נמצא', text: 'המוצר נמחק או לא קיים. ייתכן שהקישור ישן.', list: '/items', listLabel: 'לכל המוצרים' },
  document: { title: 'המסמך לא נמצא', text: 'המסמך נמחק או לא קיים. טיוטה שנמחקה לא נשמרת.', list: '/receipts', listLabel: 'לרשימת הקבלות' },
  customer: { title: 'הלקוח לא נמצא', text: 'הלקוח נמחק או לא קיים.', list: '/customers', listLabel: 'לכל הלקוחות' },
  supplier: { title: 'הספק לא נמצא', text: 'הספק נמחק או לא קיים.', list: '/suppliers', listLabel: 'לכל הספקים' },
};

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

function NotFoundView({ entity }: { entity: Entity | null }) {
  const { pathname } = useLocation();
  const e = entity ? ENTITY[entity] : null;
  // A dead address is not a "recent page".
  useEffect(() => forgetRecent(pathname), [pathname]);
  return (
    <div data-not-found className="mx-auto max-w-[720px] pt-10">
      <h1 className="mb-2 text-title-l font-semibold">{e?.title ?? 'הדף לא נמצא'}</h1>
      <p className="mb-5 text-[15px] text-ink-2">
        {e?.text ?? 'הכתובת לא קיימת או שהיכולת שהיא שייכת לה כבויה בהגדרות.'}{' '}
        <span className="ltr text-[13.5px]">{pathname}</span>
      </p>
      <div className="mb-8 flex flex-wrap gap-2">
        {e && (
          <Link to={e.list} className="inline-flex h-10 items-center rounded-s bg-bag px-4 text-[14px] font-medium text-on-accent">
            {e.listLabel}
          </Link>
        )}
        <Link
          to="/today"
          className={
            e
              ? 'inline-flex h-10 items-center rounded-s border border-control px-4 text-[14px] font-medium text-ink hover:bg-mist'
              : 'inline-flex h-10 items-center rounded-s bg-bag px-4 text-[14px] font-medium text-on-accent'
          }
        >
          חזרה להיום
        </Link>
      </div>
      <SearchBox />
      <RecentPages exclude={pathname} />
    </div>
  );
}

function SearchBox() {
  const [q, setQ] = useState('');
  const s = useSearch(q, true);
  const rows: { key: string; to: string; icon: ReactNode; label: ReactNode; sub: string }[] = q.trim()
    ? [
        ...s.items.map((it) => ({ key: it.id, to: `/items/${it.id}`, icon: <Package />, label: <BidiText text={it.name_he} />, sub: 'מוצר' })),
        ...s.docs.map((d) => ({
          key: d.id,
          to: `/documents/${d.id}`,
          icon: <FileText />,
          label: (
            <>
              {DOC_KIND[d.kind].one} <span className="ltr tnum">{d.display_number ?? 'טיוטה'}</span>
            </>
          ),
          sub: 'מסמך',
        })),
        ...s.partners.map((p) => ({
          key: p.id,
          to: `/${p.kind === 'customer' ? 'customers' : 'suppliers'}/${p.id}`,
          icon: p.kind === 'customer' ? <Building2 /> : <Factory />,
          label: p.name,
          sub: p.kind === 'customer' ? 'לקוח' : 'ספק',
        })),
        ...s.actions.map((a) => ({ key: a.to, to: a.to, icon: a.icon, label: a.label, sub: 'מסך' })),
      ].slice(0, 10)
    : [];
  return (
    <section aria-label="חיפוש" className="mb-8">
      <label className="relative block">
        <span className="sr-only">חיפוש מוצר, מסמך, לקוח או מסך</span>
        <Search className="pointer-events-none absolute top-1/2 start-3 size-4 -translate-y-1/2 text-ink-2" aria-hidden />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="חיפוש מוצר, מק״ט, ברקוד, מסמך או לקוח"
          className="h-11 w-full rounded-s border border-control bg-paper ps-9 pe-3 text-[15px] text-ink outline-none placeholder:text-ink-2 focus:border-ink-2"
        />
      </label>
      {q.trim() && (
        <ul className="mt-2 divide-y divide-line rounded-m border border-line" aria-label="תוצאות חיפוש">
          {rows.length === 0 ? (
            <li className="px-4 py-4 text-[14px] text-ink-2">לא נמצא דבר עבור „{q}”.</li>
          ) : (
            rows.map((r) => (
              <li key={r.key}>
                <ResultLink to={r.to} icon={r.icon} label={r.label} sub={r.sub} />
              </li>
            ))
          )}
        </ul>
      )}
    </section>
  );
}

function RecentPages({ exclude }: { exclude: string }) {
  const recent = useRecent();
  const label = usePageLabeler();
  const rows = recent
    .filter((r) => r.path !== exclude)
    .map((r) => ({ path: r.path, l: label(r.path) }))
    .filter((r) => r.l)
    .slice(0, 5);
  if (!rows.length) return null;
  return (
    <section aria-labelledby="nf-recent">
      <h2 id="nf-recent" className="mb-2 flex items-center gap-2 text-[14px] font-semibold text-ink">
        <History className="size-4 text-ink-2" aria-hidden />
        עמודים אחרונים
      </h2>
      <ul className="divide-y divide-line rounded-m border border-line">
        {rows.map(({ path, l }) => (
          <li key={path}>
            <ResultLink to={path} icon={l!.icon} label={<BidiText text={l!.label} />} sub={l!.sub ?? ''} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function ResultLink({ to, icon, label, sub }: { to: string; icon: ReactNode; label: ReactNode; sub: string }) {
  return (
    <Link
      to={to}
      className="flex min-h-11 items-center gap-3 px-4 py-2 text-[14px] text-ink hover:bg-mist [&>svg]:size-[18px] [&>svg]:shrink-0 [&>svg]:text-ink-2"
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {sub && <span className="text-[13px] text-ink-2">{sub}</span>}
    </Link>
  );
}
