import { BookOpen, Building2, ClipboardList, Scale, Search, ShieldCheck, SlidersHorizontal, Tags, Users, type LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { NavTabStatus } from '@/features/settings/nav-status';
import { Input } from '@/components/ui';
import { cx } from '@/lib/cx';
import { matchesSearch } from '@/lib/table';
import { searchSettings, SETTINGS_TABS, type SettingsTab } from '@/lib/settings-index';

/* ── Side nav with search (SET-3) ──────────────────────────────────── */

const TAB_ICON: Record<SettingsTab, LucideIcon> = {
  profile: SlidersHorizontal,
  business: Building2,
  rules: Scale,
  catalog: Tags,
  reasons: ClipboardList,
  users: Users,
  ledger: ShieldCheck,
  guide: BookOpen,
};

export function SettingsNav({ tab }: { tab: SettingsTab }) {
  const [q, setQ] = useState('');
  const navigate = useNavigate();
  const query = q.trim();
  /* "Users and permissions" only lists what is coming later, so nav and search skip it; its link still works, and it shows while open. */
  const hits = useMemo(() => (query ? searchSettings(query).filter((h) => h.tab !== 'users') : []), [query]);
  const tabs = SETTINGS_TABS.filter(
    (t) =>
      (t.id !== 'users' || tab === 'users') &&
      (!query || matchesSearch(`${t.label} ${t.kw}`, query) || hits.some((h) => h.tab === t.id)),
  );
  const go = (to: string) => {
    navigate(to);
    setQ('');
  };
  return (
    <div className="min-w-0 space-y-3 md:sticky md:top-20 md:self-start">
      <div className="relative">
        <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-2" aria-hidden />
        <Input
          type="search"
          data-page-filter
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && q) {
              e.preventDefault();
              e.stopPropagation();
              setQ('');
            } else if (e.key === 'Enter' && hits[0]) {
              e.preventDefault();
              go(hits[0].to);
            }
          }}
          placeholder="חיפוש בהגדרות"
          aria-label="חיפוש בהגדרות"
          className="ps-9 [&::-webkit-search-cancel-button]:hidden"
        />
      </div>
      {/* On a phone every section shows at once as wrapping chips (a sideways strip hid half of them and the current one). */}
      <nav aria-label="הגדרות" className="flex flex-wrap gap-1.5 md:flex-col md:flex-nowrap md:gap-0.5">
        {tabs.map((t) => {
          const Icon = TAB_ICON[t.id];
          const current = tab === t.id;
          return (
            <NavLink
              key={t.id}
              to={`/settings/${t.id}`}
              onClick={() => setQ('')}
              className={cx(
                'flex min-h-9 items-center gap-2 rounded-full border px-3 text-[13.5px] transition-colors pointer-coarse:min-h-11',
                'md:relative md:min-h-11 md:items-start md:gap-2.5 md:rounded-s md:border-0 md:px-3 md:py-2 md:text-[14px]',
                current
                  ? 'border-ink bg-ink font-semibold text-on-accent md:bg-mist md:text-ink md:before:absolute md:before:inset-y-2 md:before:start-0 md:before:w-[3px] md:before:rounded-full md:before:bg-bag'
                  : 'border-line text-ink-2 hover:bg-mist/60 hover:text-ink',
              )}
            >
              <Icon className={cx('size-4 shrink-0 md:mt-0.5', current ? 'md:text-bag' : 'text-ink-3')} aria-hidden />
              <span className="flex min-w-0 flex-col">
                <span>{t.label}</span>
                <NavTabStatus tab={t.id} />
              </span>
            </NavLink>
          );
        })}
      </nav>
      {query && (
        <div>
          {hits.length ? (
            <ul aria-label="תוצאות חיפוש בהגדרות" className="max-h-80 overflow-y-auto rounded-m border border-line p-1">
              {hits.map((h, i) => (
                <li key={h.id}>
                  <Link
                    to={h.to}
                    onClick={() => setQ('')}
                    className={cx(
                      'flex flex-col rounded-s px-3 py-2 hover:bg-mist/60',
                      i === 0 && 'bg-mist/40',
                    )}
                  >
                    <span className="text-[14px] text-ink">{h.label}</span>
                    <span className="text-[12px] text-ink-3">{h.tabLabel}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-1 text-[13px] text-ink-3">לא נמצאו הגדרות בשם הזה.</p>
          )}
        </div>
      )}
    </div>
  );
}

const FLASH = ['ring-2', 'ring-bag', 'ring-offset-2'];

/** `/settings/rules#rule-vat`: scrolls to the setting once it has rendered and marks it briefly. */
export function useAnchorFlash(tab: SettingsTab) {
  const { hash } = useLocation();
  useEffect(() => {
    const id = decodeURIComponent(hash.slice(1));
    if (!id) return;
    let raf = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const tick = () => {
      const el = document.getElementById(id);
      if (!el) {
        if (tries++ < 180) raf = requestAnimationFrame(tick);
        return;
      }
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
      el.classList.add(...FLASH);
      el.setAttribute('data-flash', '');
      timer = setTimeout(() => {
        el.classList.remove(...FLASH);
        el.removeAttribute('data-flash');
      }, 2400);
    };
    tick();
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, [hash, tab]);
}
