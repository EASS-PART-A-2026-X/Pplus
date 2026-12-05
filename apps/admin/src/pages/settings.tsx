import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  Boxes,
  Building2,
  Calculator,
  Camera,
  Check,
  ClipboardList,
  FileText,
  Forklift,
  Gavel,
  ImagePlus,
  Info,
  ListPlus,
  Lock,
  MapPin,
  MonitorSmartphone,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  ScanBarcode,
  Scale,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Tags,
  Timer,
  Trash2,
  TriangleAlert,
  Truck,
  Users,
  Webhook,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type Capability, type Category, type Reason, type Rules, type Uom } from '@/api/client';
import { useAllItems, useBalanceChecks, useCapabilities, useCategories, useReasons, useShape, useUoms } from '@/api/hooks';
import { DataTable, type Column } from '@/components/data-table';
import { AutosaveStatusText } from '@/components/form-status';
import { ConfirmDialog, Modal, ModalClose } from '@/components/overlay';
import { ORDER } from '@/features/guide/content';
import { ChapterList, useGuide } from '@/features/guide/guide';
import { capabilityEffect, dependents } from '@/features/settings/capability-effects';
import { CapabilityDependents, CapabilityGroups } from '@/features/settings/capability-groups';
import { LEDGER_RECENT, LedgerVerdict, latestCheck, newestFirst } from '@/features/settings/ledger-verdict';
import { NavTabStatus } from '@/features/settings/nav-status';
import { Button, Chip, EmptyState, ErrorState, Field, IconButton, Input, PageHeader, Select, Skeleton, Switch } from '@/components/ui';
import {
  isValidIsraeliId,
  LOGO_MAX_BYTES,
  qkProfile,
  saveProfile,
  useBusinessDetails,
  useTenantProfile,
  writeBusinessLogo,
  type BusinessDetails,
} from '@/lib/business';
import { cx } from '@/lib/cx';
import { fmtDateTime, fmtNum } from '@/lib/format';
import { useAutosave } from '@/lib/forms';
import { useForkliftAnimation } from '@/lib/motion-prefs';
import { CAPABILITY, PROFILE } from '@/lib/labels';
import { matchesSearch } from '@/lib/table';
import { searchSettings, SETTINGS_TABS, type SettingsTab } from '@/lib/settings-index';
import { toastUndo } from '@/lib/undo';

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.userMessage : fallback);

export function SettingsPage() {
  const params = useParams();
  const tab: SettingsTab = SETTINGS_TABS.some((t) => t.id === params.tab) ? (params.tab as SettingsTab) : 'profile';
  useAnchorFlash(tab);
  return (
    <div className="page-mid">
      <PageHeader title="הגדרות" />
      <div className="grid gap-6 md:grid-cols-[230px_1fr] md:gap-10">
        <SettingsNav tab={tab} />
        {/* Settings read as a column of rows: past ~800px a switch drifts too far from its label. */}
        <div className="min-w-0 max-w-[820px]">
          {tab === 'profile' && <ProfileTab />}
          {tab === 'business' && <BusinessTab />}
          {tab === 'rules' && <RulesTab />}
          {tab === 'catalog' && <CatalogTab />}
          {tab === 'reasons' && <ReasonsTab />}
          {tab === 'users' && <UsersTab />}
          {tab === 'ledger' && <LedgerTab />}
          {tab === 'guide' && <GuideTab />}
        </div>
      </div>
    </div>
  );
}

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

function SettingsNav({ tab }: { tab: SettingsTab }) {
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
function useAnchorFlash(tab: SettingsTab) {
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

function Toggle({ checked, onChange, disabled, locked, label, id }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; locked?: boolean; label: string; id?: string }) {
  return <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} locked={locked} label={label} />;
}

/** Every tab opens the same way: what this section is, in one sentence, and its main action. */
function TabHeader({ title, text, aside, id }: { title: ReactNode; text?: ReactNode; aside?: ReactNode; id?: string }) {
  return (
    <header className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0 max-w-[60ch]">
        <h2 id={id} className="text-[18px] leading-snug font-semibold">
          {title}
        </h2>
        {text && <p className="mt-1 text-[13.5px] text-pretty text-ink-2">{text}</p>}
      </div>
      {aside}
    </header>
  );
}

/* ── Profile and capabilities (02 §11, SET-1) ─────────────────────── */

const names = (cs: Capability[]) => cs.map((c) => CAPABILITY[c].name).join(', ');

const CAP_ICON: Partial<Record<Capability, LucideIcon>> = {
  multi_uom: Boxes,
  locations: MapPin,
  lots: Timer,
  barcode: ScanBarcode,
  abc_counting: ClipboardList,
  suppliers: Truck,
  reservations: FileText,
  computed_reorder: Calculator,
  photo_receiving: Camera,
  custom_fields: ListPlus,
  api_webhooks: Webhook,
  tenders: Gavel,
};

function ProfileTab() {
  const caps = useCapabilities();
  const qc = useQueryClient();
  const patch = useMutation({
    mutationFn: (body: { on?: Capability[]; off?: Capability[] }) => unwrap(api.PATCH('/api/v1/tenant/capabilities', { body: body as never })),
    onSettled: () => qc.invalidateQueries({ queryKey: ['tenant'] }),
  });
  const [forklift, setForklift] = useForkliftAnimation();
  if (!caps.data) return <Skeleton className="h-96" />;
  const active = new Set(caps.data.capabilities);
  const profile = caps.data.profile;

  /** Applies at once; the toast says what changed and offers "בטל" (G-3). */
  const change = async (list: Capability[], on: boolean) => {
    const body = on ? { on: list } : { off: list };
    try {
      await patch.mutateAsync(body);
    } catch (e) {
      toast.error(errText(e, 'השינוי נכשל.'));
      return;
    }
    const left = on ? [] : list.flatMap((c) => dependents(c, active)).filter((d) => !list.includes(d));
    const effect = list.map((c) => capabilityEffect(c, on)).join(' ');
    toastUndo({
      message: on
        ? list.length === 1
          ? `היכולת הופעלה: ${CAPABILITY[list[0]!].name}`
          : `היכולות הופעלו: ${names(list)}`
        : 'היכולת כובתה. הנתונים נשמרים; רק יוסתרו.',
      description: left.length ? `${effect} שימו לב: ${names(left)} תלויה ביכולת הזו.` : effect,
      undo: () => patch.mutateAsync(on ? { off: list } : { on: list }),
      undoneMessage: 'השינוי בוטל',
    });
  };

  const capRow = (c: Capability) => {
    const on = active.has(c);
    const missing = CAPABILITY[c].needs?.filter((n) => !active.has(n)) ?? [];
    const locked = !on && missing.length > 0;
    const Icon = CAP_ICON[c] ?? Sparkles;
    return (
      <li key={c} id={`cap-${c}`} data-locked={locked || undefined} className="flex items-start gap-3.5 px-4 py-3.5">
        {/* The icon carries the state at a glance: tinted when on, grey when off, so a column of twelve can be scanned. */}
        <span
          aria-hidden
          className={cx(
            'mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-m transition-colors',
            on ? 'bg-bag-tint text-bag' : 'bg-mist text-ink-3',
          )}
        >
          <Icon className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <label htmlFor={`cap-sw-${c}`} className={cx('block text-[14.5px] font-medium', locked ? 'text-ink-2' : 'cursor-pointer')}>
            {CAPABILITY[c].name}
          </label>
          <div className="text-[13px] text-ink-2">{CAPABILITY[c].text}</div>
          {locked && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12.5px] text-ink-2">
              <Lock className="size-3.5 shrink-0" aria-hidden />
              <span>נעול · דורש: {names(missing)}</span>
              <span aria-hidden>·</span>
              <button
                type="button"
                className="font-medium text-bag underline underline-offset-2 hover:text-ink disabled:opacity-60"
                aria-label={`הפעל ${names(missing)}`}
                disabled={patch.isPending}
                onClick={() => void change(missing, true)}
              >
                הפעל
              </button>
            </div>
          )}
          <CapabilityDependents cap={c} active={active} />
        </div>
        <div className="mt-2">
          <Toggle
            id={`cap-sw-${c}`}
            checked={on}
            label={CAPABILITY[c].name}
            locked={locked}
            disabled={patch.isPending}
            onChange={(v) => void change([c], v)}
          />
        </div>
      </li>
    );
  };

  const total = Object.keys(CAPABILITY).length;
  return (
    <div>
      <TabHeader
        title="יכולות"
        text="מדליקים רק את מה שהעסק צריך, והמסכים מתאימים את עצמם. כיבוי מסתיר בלבד: הנתונים נשמרים וחוזרים כשמדליקים שוב."
        aside={
          <span className="tnum text-[13px] text-ink-2">
            <span className="font-semibold text-ink">{fmtNum(active.size)}</span> מתוך {fmtNum(total)} פעילות
          </span>
        }
      />
      {/* The profile is only where the business started (set at setup, not switchable here), so it is a quiet note, not a heading. */}
      <p id="profile" className="mb-6 flex items-start gap-2 rounded-m bg-mist/60 px-3.5 py-2.5 text-[13px] text-ink-2">
        <Info className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden />
        <span>
          העסק הוקם עם <span className="font-semibold text-ink">פרופיל {PROFILE[profile].name}</span>, שהדליק את יכולות הבסיס. מכאן כל יכולת נדלקת ונכבית לבד.
        </span>
      </p>
      <CapabilityGroups active={active} row={capRow} />

      {/* Per-device preferences are not capabilities: their own block, set apart and labelled as such. */}
      <section aria-labelledby="device-h" className="mt-10">
        <div className="overflow-hidden rounded-m border border-line">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-line bg-mist/50 px-4 py-2.5">
            <h3 id="device-h" className="flex items-center gap-2 text-[14px] font-semibold">
              <MonitorSmartphone className="size-4 text-ink-3" aria-hidden />
              במכשיר הזה
            </h3>
            <span className="text-[12.5px] text-ink-3">לא משפיע על משתמשים אחרים</span>
          </div>
          <ul>
            <li className="flex items-start gap-3.5 px-4 py-3.5">
              <span
                aria-hidden
                className={cx('mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-m', forklift ? 'bg-bag-tint text-bag' : 'bg-mist text-ink-3')}
              >
                <Forklift className="size-[18px]" />
              </span>
              <div className="min-w-0 flex-1">
                <label htmlFor="pref-forklift" className="block cursor-pointer text-[14.5px] font-medium">
                  טעינה במלגזה
                </label>
                <div className="text-[13px] text-ink-2">מלגזות מעמיסות משטחים על המשאיות במפת המחסן. כיבוי משאיר את התנועה בלי אנימציה.</div>
              </div>
              <div className="mt-2">
                <Toggle id="pref-forklift" checked={forklift} label="טעינה במלגזה" onChange={setForklift} />
              </div>
            </li>
          </ul>
        </div>
      </section>
    </div>
  );
}

/* ── Business details (SET-2): kept on this device until the API has a place for them ── */

function BusinessTab() {
  const profile = useTenantProfile();
  const biz = useBusinessDetails();
  if (profile.error) return <ErrorState error={profile.error} onRetry={() => void profile.refetch()} />;
  if (!profile.data) return <Skeleton className="h-96" />;
  return <BusinessForm initial={biz} />;
}

/** Name, tax id and address autosave to `/tenant/profile` (shared); the logo stays in this browser. */
function BusinessForm({ initial }: { initial: BusinessDetails }) {
  const qc = useQueryClient();
  const [v, setV] = useState<BusinessDetails>(initial);
  const [taxTouched, setTaxTouched] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const taxOk = !v.tax_id.trim() || isValidIsraeliId(v.tax_id);
  const auto = useAutosave({
    value: v,
    delay: 600,
    enabled: taxOk,
    save: async (x) => {
      const saved = await saveProfile(x);
      qc.setQueryData(qkProfile, saved);
      writeBusinessLogo(x.logo);
    },
  });
  const set = (k: keyof BusinessDetails) => (e: { target: { value: string } }) => setV((p) => ({ ...p, [k]: e.target.value }));

  const pickLogo = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast.error('הקובץ אינו תמונה. בחרו PNG,‏ JPG,‏ SVG או WebP.');
      return;
    }
    if (file.size > LOGO_MAX_BYTES) {
      toast.error(`הלוגו גדול מדי (${Math.ceil(file.size / 1024)}KB). עד ${LOGO_MAX_BYTES / 1024}KB.`);
      return;
    }
    const r = new FileReader();
    r.onload = () => setV((p) => ({ ...p, logo: String(r.result) }));
    r.onerror = () => toast.error('לא הצלחנו לקרוא את הקובץ.');
    r.readAsDataURL(file);
  };

  const missing = [!v.name.trim() && 'שם', !v.tax_id.trim() && 'ח.פ.', !v.address.trim() && 'כתובת'].filter(Boolean);
  return (
    <div>
      <TabHeader
        title="פרטי העסק"
        text="מופיעים בראש כל תעודה שמודפסת מהמערכת, אצל כל המשתמשים."
        aside={
          /* Before the first edit the status line would be empty: say up front that there is no save button. */
          !auto.dirty && !auto.savedAt && auto.status !== 'saving' && auto.status !== 'error' ? (
            <span className="text-[13px] text-ink-3">השינויים נשמרים אוטומטית</span>
          ) : (
            <AutosaveStatusText auto={auto} />
          )
        }
      />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div className="space-y-5">
          <Field label="שם העסק" htmlFor="biz-name" hint="כפי שיופיע בראש תעודת משלוח והצעת מחיר.">
            <Input id="biz-name" value={v.name} onChange={set('name')} placeholder="פלסטיק פלוס בע״מ" autoComplete="organization" />
          </Field>
          <Field
            className="max-w-64"
            label="ח.פ. / עוסק מורשה"
            htmlFor="biz-tax"
            error={taxTouched && !taxOk ? 'המספר לא תקין: 9 ספרות עם ספרת ביקורת.' : null}
            hint="9 ספרות."
          >
            <Input
              id="biz-tax"
              numeric
              inputMode="numeric"
              value={v.tax_id}
              invalid={taxTouched && !taxOk}
              aria-describedby={taxTouched && !taxOk ? 'biz-tax-err' : undefined}
              onChange={(e) => setV((p) => ({ ...p, tax_id: e.target.value.replace(/[^\d-\s]/g, '') }))}
              onBlur={() => setTaxTouched(true)}
            />
          </Field>
          <Field label="כתובת" htmlFor="biz-address">
            <Input id="biz-address" value={v.address} onChange={set('address')} placeholder="רחוב, מספר, עיר" autoComplete="street-address" />
          </Field>
          <div id="biz-logo" className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium text-ink-2">לוגו</span>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex size-16 items-center justify-center overflow-hidden rounded-s border border-line bg-paper">
                {v.logo ? (
                  <img src={v.logo} alt="הלוגו של העסק" className="max-h-full max-w-full object-contain" />
                ) : (
                  <Building2 className="size-6 text-ink-3" aria-hidden />
                )}
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/svg+xml,image/webp"
                className="sr-only"
                aria-label="קובץ לוגו"
                tabIndex={-1}
                onChange={(e) => {
                  pickLogo(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <Button size="s" icon={<ImagePlus className="size-4" />} onClick={() => fileRef.current?.click()}>
                {v.logo ? 'החלף לוגו' : 'העלה לוגו'}
              </Button>
              {v.logo && (
                <Button size="s" variant="quiet" onClick={() => setV((p) => ({ ...p, logo: '' }))}>
                  הסר לוגו
                </Button>
              )}
            </div>
            <p className="text-[13px] text-ink-3">PNG,‏ JPG,‏ SVG או WebP, עד {LOGO_MAX_BYTES / 1024}KB.</p>
            {/* Only the logo stays on this device, so the note sits by the logo, in a quiet tone that keeps amber for real alerts. */}
            <p className="flex items-start gap-1.5 text-[12.5px] text-ink-3">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              הלוגו נשמר בדפדפן הזה בלבד ויופיע רק במסמכים שמודפסים ממנו. שאר הפרטים נשמרים בשרת לכל המשתמשים.
            </p>
          </div>
          {!taxOk && (
            <p role="status" className="flex items-center gap-1.5 text-[13px] text-danger">
              <TriangleAlert className="size-4 shrink-0" aria-hidden />
              לא נשמר עד שמספר ח.פ. יהיה תקין.
            </p>
          )}
        </div>

        {/* A miniature of the printed page: what is missing shows as a dashed gap where it will go. */}
        <aside aria-label="תצוגה מקדימה של ראש מסמך" className="self-start lg:sticky lg:top-20">
          <div className="mb-2 text-[12.5px] font-medium text-ink-2">כך זה ייראה בראש מסמך</div>
          <div className="rounded-m border border-line bg-paper p-4 shadow-sm">
            <div className="flex items-start gap-3 border-b-2 border-ink pb-3">
              {v.logo && <img src={v.logo} alt="" className="size-12 shrink-0 object-contain" />}
              <div className="min-w-0 space-y-0.5 text-[13px] leading-relaxed">
                <div className={cx('text-[15px] font-semibold', v.name.trim() ? 'text-ink' : 'text-ink-3')}>{v.name.trim() || 'שם העסק'}</div>
                {v.tax_id.trim() ? (
                  <div className="text-ink-2">
                    ח.פ. <span className="tnum" dir="ltr">{v.tax_id.trim()}</span>
                  </div>
                ) : (
                  <div className="w-fit rounded-s border border-dashed border-line-strong px-1.5 text-[12px] text-ink-3">ח.פ.</div>
                )}
                {v.address.trim() ? (
                  <div className="text-ink-2">{v.address.trim()}</div>
                ) : (
                  <div className="w-fit rounded-s border border-dashed border-line-strong px-1.5 text-[12px] text-ink-3">כתובת</div>
                )}
              </div>
            </div>
            <div aria-hidden className="mt-3 space-y-1.5">
              <div className="h-1.5 w-2/3 rounded-full bg-mist" />
              <div className="h-1.5 w-1/2 rounded-full bg-mist" />
            </div>
          </div>
          {missing.length > 0 && (
            <p className="mt-2 text-[12.5px] text-signal">חסר בראש המסמך: {missing.join(', ')}.</p>
          )}
        </aside>
      </div>
    </div>
  );
}

/* ── Business rules ────────────────────────────────────────────────── */

/** Which rule each row edits, to mark the rows changed since the last save. */
const RULE_ROW_KEY: Record<string, keyof Rules> = {
  'rule-negative': 'allow_negative_stock',
  'rule-reservation': 'reservation_window_days',
  'rule-reorder': 'reorder_policy',
  'rule-recount': 'count_recount_threshold_pct',
  'rule-weight': 'weight_tolerance_pct',
  'rule-approval': 'require_approval_before_post',
  'rule-quote': 'quote_validity_days',
  'rule-vat': 'vat_rate',
};

type RuleNumber = 'reservation_window_days' | 'quote_validity_days' | 'count_recount_threshold_pct' | 'weight_tolerance_pct' | 'vat_rate';

/** Sane ranges for the numeric rules (the API accepts any number today; see docs/specs/backlog.md). */
export function rulesErrors(r: Pick<Rules, RuleNumber>): Partial<Record<RuleNumber, string>> {
  const e: Partial<Record<RuleNumber, string>> = {};
  const wholeDays = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
  const pct = (v: string) => /^\d{1,3}(\.\d{1,2})?$/.test(v.trim()) && Number(v) <= 100;
  if (!wholeDays(r.reservation_window_days, 0, 365)) e.reservation_window_days = 'מספר ימים שלם בין 0 ל-365';
  if (!wholeDays(r.quote_validity_days, 1, 365)) e.quote_validity_days = 'מספר ימים שלם בין 1 ל-365';
  if (!pct(r.count_recount_threshold_pct)) e.count_recount_threshold_pct = 'אחוז בין 0 ל-100';
  if (!pct(r.weight_tolerance_pct)) e.weight_tolerance_pct = 'אחוז בין 0 ל-100';
  if (!pct(r.vat_rate)) e.vat_rate = 'אחוז בין 0 ל-100';
  return e;
}

function RulesTab() {
  const shape = useShape();
  const qc = useQueryClient();
  const [r, setR] = useState<Rules | null>(null);
  useEffect(() => {
    if (shape.data) setR(shape.data.rules);
  }, [shape.data]);
  const unsaved = !!r && !!shape.data && JSON.stringify(r) !== JSON.stringify(shape.data.rules);
  /* Rules are saved by hand, so closing the tab with changes asks first. */
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);
  const save = useMutation({
    mutationFn: (body: Partial<Rules>) => unwrap(api.PATCH('/api/v1/tenant/rules', { body: body as never })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tenant'] });
      toast.success('הכללים נשמרו');
    },
    onError: (e) => toast.error(errText(e, 'השמירה נכשלה.')),
  });
  if (!r || !shape.data) return <Skeleton className="h-96" />;
  const dirty = unsaved;
  const errors = rulesErrors(r);
  const invalid = Object.keys(errors).length > 0;
  /** An input plus its error line; whole days are kept as numbers, NaN while the field is empty. */
  const num = (key: keyof typeof errors, label: string, suffix: string, value: string, onChange: (v: string) => void) => (
    <div className="flex w-32 shrink-0 flex-col gap-1">
      <Input numeric aria-label={label} suffix={suffix} value={value} invalid={!!errors[key]} onChange={(e) => onChange(e.target.value)} />
      {errors[key] && (
        <p className="text-[12.5px] text-danger" data-rule-error={key}>
          {errors[key]}
        </p>
      )}
    </div>
  );
  const days = (v: string) => (v.trim() === '' ? Number.NaN : Number(v));
  const dayText = (n: number) => (Number.isNaN(n) ? '' : String(n));
  const saved = shape.data.rules;
  const changedRows = Object.entries(RULE_ROW_KEY).filter(([, k]) => r[k] !== saved[k]).map(([id]) => id);
  /** A switch stays beside its label on a phone too; a field drops under the text when the row is narrow. */
  const row = (id: string, title: string, text: ReactNode, control: ReactNode, inline = false) => (
    <li
      id={id}
      className={cx(
        'flex items-center justify-between gap-x-6 gap-y-3 px-4 py-4',
        inline ? 'flex-nowrap' : 'flex-wrap',
        changedRows.includes(id) && 'relative before:absolute before:inset-y-2 before:start-0 before:w-[3px] before:rounded-full before:bg-bag',
      )}
    >
      <div className="min-w-0 max-w-[52ch] flex-1">
        <div className="text-[14.5px] font-medium">
          {title}
          {changedRows.includes(id) && <span className="ms-2 text-[12px] font-normal text-bag">שונה, לא נשמר</span>}
        </div>
        <div className="text-[13px] text-ink-2">{text}</div>
      </div>
      {control}
    </li>
  );
  return (
    <div>
      <TabHeader title="כללים" text="איך המערכת מתנהגת ברישום, בספירה ובהצעות מחיר. השינויים חלים על כל המשתמשים אחרי ״שמור כללים״." />
      <div className="space-y-4">
      <section aria-labelledby="rules-stock-h" className="max-w-[720px] overflow-hidden rounded-m border border-line">
        <h3 id="rules-stock-h" className="border-b border-line bg-mist/50 px-4 py-2.5 text-[14px] font-semibold">מלאי</h3>
        <ul className="divide-y divide-line">
        {row(
          'rule-negative',
          'מלאי שלילי',
          'כשכבוי, רישום שיוריד יתרה מתחת לאפס נחסם עם הודעה. מומלץ להשאיר כבוי.',
          <Toggle label="מלאי שלילי" checked={r.allow_negative_stock} onChange={(v) => setR({ ...r, allow_negative_stock: v })} />,
          true,
        )}
        {row(
          'rule-reservation',
          'אופק שריון',
          'הזמנות שמועד האספקה שלהן בטווח הזה משריינות מלאי מיד; מאוחרות יותר נחשבות ביקוש עתידי.',
          num('reservation_window_days', 'אופק שריון', 'ימים', dayText(r.reservation_window_days), (v) => setR({ ...r, reservation_window_days: days(v) })),
        )}
        {row(
          'rule-reorder',
          'מדיניות נקודת הזמנה',
          'ידנית, או מחושבת מביקוש יומי × זמן אספקה + מלאי ביטחון.',
          <Select aria-label="מדיניות נקודת הזמנה" className="w-32 shrink-0" value={r.reorder_policy} onChange={(e) => setR({ ...r, reorder_policy: e.target.value as Rules['reorder_policy'] })}>
            <option value="manual">ידנית</option>
            <option value="computed">מחושבת</option>
          </Select>,
        )}
        </ul>
      </section>
      <section aria-labelledby="rules-counts-h" className="max-w-[720px] overflow-hidden rounded-m border border-line">
        <h3 id="rules-counts-h" className="border-b border-line bg-mist/50 px-4 py-2.5 text-[14px] font-semibold">ספירות וקבלה</h3>
        <ul className="divide-y divide-line">
        {row(
          'rule-recount',
          'סף לספירה חוזרת',
          'הפרש בין המערכת לספירה מעל האחוז הזה מבקש לספור את השורה שוב.',
          num('count_recount_threshold_pct', 'סף לספירה חוזרת', '%', r.count_recount_threshold_pct, (v) => setR({ ...r, count_recount_threshold_pct: v })),
        )}
        {row(
          'rule-weight',
          'סטיית משקל מותרת',
          'בקבלה לפי ק״ג: הפרש בין המשקל לספירה בתוך הטווח הזה נחשב תקין.',
          num('weight_tolerance_pct', 'סטיית משקל מותרת', '%', r.weight_tolerance_pct, (v) => setR({ ...r, weight_tolerance_pct: v })),
        )}
        </ul>
      </section>
      <section aria-labelledby="rules-docs-h" className="max-w-[720px] overflow-hidden rounded-m border border-line">
        <h3 id="rules-docs-h" className="border-b border-line bg-mist/50 px-4 py-2.5 text-[14px] font-semibold">מסמכים והצעות מחיר</h3>
        <ul className="divide-y divide-line">
        {row(
          'rule-approval',
          'אישור לפני רישום',
          'זרימה של שני אנשים: טיוטה ← מאושר ← נרשם. כשכבוי, טיוטה נרשמת ישירות.',
          <Toggle
            label="אישור לפני רישום"
            checked={r.require_approval_before_post}
            onChange={(v) => setR({ ...r, require_approval_before_post: v })}
          />,
          true,
        )}
        {row(
          'rule-quote',
          'תוקף הצעת מחיר',
          'ברירת מחדל להצעות חדשות.',
          num('quote_validity_days', 'תוקף הצעת מחיר', 'ימים', dayText(r.quote_validity_days), (v) => setR({ ...r, quote_validity_days: days(v) })),
        )}
        {row(
          'rule-vat',
          'מע״מ',
          'שיעור המע״מ בהצעות מחיר.',
          num('vat_rate', 'מע״מ', '%', r.vat_rate, (v) => setR({ ...r, vat_rate: v })),
        )}
        </ul>
      </section>
      </div>
      {/* The save button would sit under the last rule; while there are changes the bar follows the scroll so they are not left behind. */}
      <div
        className={cx(
          'mt-6 flex gap-2',
          dirty &&
            'sticky bottom-0 z-10 max-w-[720px] flex-wrap items-center rounded-t-m border border-b-0 border-line bg-paper px-4 py-3 shadow-[0_-4px_12px_-8px_var(--color-ink)]',
        )}
      >
        {dirty && (
          <span className="me-auto self-center text-[13px] font-medium text-ink" role="status">
            {changedRows.length === 1 ? 'שינוי אחד לא נשמר' : changedRows.length ? `${changedRows.length} שינויים לא נשמרו` : 'יש שינויים שלא נשמרו'}
          </span>
        )}
        <Button variant="primary" className="disabled:border-line disabled:bg-mist disabled:text-ink-2" disabled={!dirty || invalid} loading={save.isPending} onClick={() => save.mutate(r)}>
          שמור כללים
        </Button>
        {invalid && <span className="self-center text-[13px] text-danger">תקן את השדות המסומנים כדי לשמור.</span>}
        {!dirty && !invalid && <span className="self-center text-[13px] text-ink-2">אין שינויים</span>}
        {dirty && (
          <Button variant="quiet" onClick={() => setR(shape.data!.rules)}>
            בטל שינויים
          </Button>
        )}
      </div>
    </div>
  );
}

/* ── Categories and units of measure (SET-2, use case C08) ─────────── */

const usedText = (n: number) => (n === 1 ? 'מוצר אחד' : `${fmtNum(n)} מוצרים`);

function CatalogTab() {
  return (
    <div className="space-y-10">
      <CategoriesSection />
      <UomsSection />
    </div>
  );
}

function CategoriesSection() {
  const cats = useCategories();
  const items = useAllItems();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Category | 'new' | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['categories'] });
  const usage = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of items.data ?? []) m.set(it.category_id, (m.get(it.category_id) ?? 0) + 1);
    return m;
  }, [items.data]);
  const rows = useMemo(
    () => (cats.data ? [...cats.data].sort((a, b) => a.sort - b.sort || a.name_he.localeCompare(b.name_he, 'he')) : undefined),
    [cats.data],
  );

  const remove = async (c: Category) => {
    try {
      await unwrap(api.DELETE('/api/v1/categories/{category_id}', { params: { path: { category_id: c.id } } }));
    } catch (e) {
      toast.error(errText(e, 'המחיקה נכשלה.'));
      return;
    }
    await refresh();
    toastUndo({
      message: `הקטגוריה "${c.name_he}" נמחקה`,
      undo: async () => {
        await unwrap(
          api.POST('/api/v1/categories', { body: { slug: c.slug, name_he: c.name_he, name_en: c.name_en, sort: c.sort } as never }),
        );
        await refresh();
      },
      undoneMessage: 'הקטגוריה הוחזרה',
    });
  };

  const columns: Column<Category>[] = [
    {
      id: 'name',
      header: 'שם',
      cell: (c) => (
        <div>
          <div className="font-medium">{c.name_he}</div>
          {c.name_en && (
            <div className="text-[12.5px] text-ink-3">
              <bdi dir="ltr">{c.name_en}</bdi>
            </div>
          )}
        </div>
      ),
    },
    { id: 'slug', header: 'מזהה', cell: (c) => <span className="ltr text-[12.5px] text-ink-2">{c.slug}</span> },
    {
      id: 'used',
      header: 'מוצרים',
      num: true,
      cell: (c) => (items.data ? <span className="tnum">{fmtNum(usage.get(c.id) ?? 0)}</span> : '…'),
    },
  ];

  return (
    <section id="categories" aria-labelledby="cats-h">
      <TabHeader
        id="cats-h"
        title="קטגוריות"
        text="כל מוצר שייך לקטגוריה אחת. קטגוריה שיש בה מוצרים אי אפשר למחוק."
        aside={
          <Button size="s" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
            קטגוריה חדשה
          </Button>
        }
      />
      <DataTable
        label="קטגוריות"
        rows={rows}
        columns={columns}
        rowKey={(c) => c.id}
        loading={cats.isLoading}
        error={cats.error}
        onRetry={() => cats.refetch()}
        pageSize={0}
        dense
        stickyHeader={false}
        empty="עוד אין קטגוריות. כל מוצר צריך קטגוריה, אז מתחילים כאן."
        emptyAction={
          <Button size="s" variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
            הוסף קטגוריה ראשונה
          </Button>
        }
        rowActions={(c) => {
          const n = usage.get(c.id) ?? 0;
          return (
            <>
              <IconButton size="s" label={`ערוך ${c.name_he}`} onClick={() => setEditing(c)}>
                <Pencil className="size-4" />
              </IconButton>
              <IconButton
                size="s"
                label={n ? `אי אפשר למחוק את ${c.name_he}: יש בה ${usedText(n)}` : `מחק ${c.name_he}`}
                disabled={n > 0 || !items.data}
                className="disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
                onClick={() => void remove(c)}
              >
                <Trash2 className="size-4" />
              </IconButton>
            </>
          );
        }}
      />
      <CategoryModal
        key={editing === 'new' ? 'new' : (editing?.id ?? 'closed')}
        editing={editing}
        nextSort={Math.max(0, ...(cats.data ?? []).map((c) => c.sort)) + 1}
        onClose={() => setEditing(null)}
        onSaved={refresh}
      />
    </section>
  );
}

function CategoryModal({
  editing,
  nextSort,
  onClose,
  onSaved,
}: {
  editing: Category | 'new' | null;
  nextSort: number;
  onClose: () => void;
  onSaved: () => unknown;
}) {
  const cur = editing && editing !== 'new' ? editing : null;
  const [name, setName] = useState(cur?.name_he ?? '');
  const [nameEn, setNameEn] = useState(cur?.name_en ?? '');
  const [slug, setSlug] = useState(cur?.slug ?? '');
  const save = useMutation({
    mutationFn: () => {
      const body = { name_he: name.trim(), name_en: nameEn.trim() || null, slug };
      return cur
        ? unwrap(api.PATCH('/api/v1/categories/{category_id}', { params: { path: { category_id: cur.id } }, body: body as never }))
        : unwrap(api.POST('/api/v1/categories', { body: { ...body, sort: nextSort } as never }));
    },
    onSuccess: async () => {
      await onSaved();
      onClose();
      toast.success(cur ? 'הקטגוריה עודכנה' : 'הקטגוריה נוספה');
    },
    onError: (e) => toast.error(errText(e, 'השמירה נכשלה.')),
  });
  return (
    <Modal open={editing !== null} onOpenChange={(o) => !o && onClose()} title={cur ? 'עריכת קטגוריה' : 'קטגוריה חדשה'} width={440}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="שם" htmlFor="cat-name" required>
          <Input id="cat-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="שקיות אשפה" />
        </Field>
        <Field label="שם באנגלית" htmlFor="cat-en">
          <Input id="cat-en" dir="ltr" className="text-end" value={nameEn} onChange={(e) => setNameEn(e.target.value)} />
        </Field>
        <Field label="מזהה" htmlFor="cat-slug" required hint="אותיות אנגליות קטנות, ספרות ומקף, למשל trash-bags. משמש בכתובות ובייבוא.">
          <Input
            id="cat-slug"
            dir="ltr"
            className="text-end"
            value={slug}
            onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 64))}
          />
        </Field>
        <div className="flex flex-row-reverse justify-start gap-2 pt-2">
          <Button type="submit" variant="primary" disabled={!name.trim() || !slug} loading={save.isPending}>
            {cur ? 'שמור' : 'הוסף קטגוריה'}
          </Button>
          <ModalClose asChild>
            <Button type="button" variant="quiet">
              ביטול
            </Button>
          </ModalClose>
        </div>
      </form>
    </Modal>
  );
}

function UomsSection() {
  const uoms = useUoms();
  const items = useAllItems();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Uom | 'new' | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['uoms'] });
  // The list endpoint gives each item's base and display unit; deeper units of a chain are
  // checked by the server (409 uom.in_use).
  const usage = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of items.data ?? [])
      for (const u of new Set([it.base_uom_code, it.display_uom_code])) m.set(u, (m.get(u) ?? 0) + 1);
    return m;
  }, [items.data]);

  const remove = async (u: Uom) => {
    try {
      await unwrap(api.DELETE('/api/v1/uoms/{code}', { params: { path: { code: u.code } } }));
    } catch (e) {
      toast.error(errText(e, 'המחיקה נכשלה.'));
      return;
    }
    await refresh();
    toastUndo({
      message: `היחידה "${u.name_he}" נמחקה`,
      undo: async () => {
        await unwrap(
          api.POST('/api/v1/uoms', {
            body: { code: u.code, name_he: u.name_he, name_en: u.name_en, precision: u.precision, is_weight: u.is_weight } as never,
          }),
        );
        await refresh();
      },
      undoneMessage: 'היחידה הוחזרה',
    });
  };

  const columns: Column<Uom>[] = [
    {
      id: 'name',
      header: 'שם',
      cell: (u) => (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{u.name_he}</span>
          {u.is_weight && <Chip>משקל</Chip>}
        </div>
      ),
    },
    { id: 'code', header: 'קוד', cell: (u) => <span className="ltr text-[12.5px] text-ink-2">{u.code}</span> },
    { id: 'precision', header: 'ספרות אחרי הנקודה', num: true, headClassName: 'max-w-[6.5rem] whitespace-normal', cell: (u) => <span className="tnum">{u.precision}</span> },
    {
      id: 'used',
      header: 'מוצרים',
      num: true,
      title: 'מוצרים שזו יחידת הבסיס או יחידת התצוגה שלהם',
      cell: (u) => (items.data ? <span className="tnum">{fmtNum(usage.get(u.code) ?? 0)}</span> : '…'),
    },
  ];

  return (
    <section id="uoms" aria-labelledby="uoms-h">
      <TabHeader
        id="uoms-h"
        title="יחידות מידה"
        text="הרשימה שממנה בונים את שרשרת היחידות של כל מוצר (יחידה ← גליל ← קרטון). יחידה שמוצר משתמש בה אי אפשר למחוק."
        aside={
          <Button size="s" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
            יחידה חדשה
          </Button>
        }
      />
      <DataTable
        label="יחידות מידה"
        rows={uoms.data}
        columns={columns}
        rowKey={(u) => u.code}
        loading={uoms.isLoading}
        error={uoms.error}
        onRetry={() => uoms.refetch()}
        pageSize={0}
        dense
        stickyHeader={false}
        empty="עוד אין יחידות מידה. בלי יחידה אי אפשר ליצור מוצר."
        emptyAction={
          <Button size="s" variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
            הוסף יחידה ראשונה
          </Button>
        }
        rowActions={(u) => {
          const n = usage.get(u.code) ?? 0;
          return (
            <>
              <IconButton size="s" label={`ערוך ${u.name_he}`} onClick={() => setEditing(u)}>
                <Pencil className="size-4" />
              </IconButton>
              <IconButton
                size="s"
                label={n ? `אי אפשר למחוק את ${u.name_he}: ${usedText(n)} משתמשים בה` : `מחק ${u.name_he}`}
                disabled={n > 0 || !items.data}
                className="disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
                onClick={() => void remove(u)}
              >
                <Trash2 className="size-4" />
              </IconButton>
            </>
          );
        }}
      />
      <UomModal key={editing === 'new' ? 'new' : (editing?.code ?? 'closed')} editing={editing} onClose={() => setEditing(null)} onSaved={refresh} />
    </section>
  );
}

function UomModal({ editing, onClose, onSaved }: { editing: Uom | 'new' | null; onClose: () => void; onSaved: () => unknown }) {
  const cur = editing && editing !== 'new' ? editing : null;
  const [name, setName] = useState(cur?.name_he ?? '');
  const [code, setCode] = useState(cur?.code ?? '');
  const [precision, setPrecision] = useState(cur?.precision ?? 0);
  const [isWeight, setIsWeight] = useState(cur?.is_weight ?? false);
  const save = useMutation({
    mutationFn: () => {
      const body = { name_he: name.trim(), precision, is_weight: isWeight };
      return cur
        ? unwrap(api.PATCH('/api/v1/uoms/{code}', { params: { path: { code: cur.code } }, body: body as never }))
        : unwrap(api.POST('/api/v1/uoms', { body: { ...body, code } as never }));
    },
    onSuccess: async () => {
      await onSaved();
      onClose();
      toast.success(cur ? 'היחידה עודכנה' : 'היחידה נוספה');
    },
    onError: (e) => toast.error(errText(e, 'השמירה נכשלה.')),
  });
  return (
    <Modal open={editing !== null} onOpenChange={(o) => !o && onClose()} title={cur ? 'עריכת יחידת מידה' : 'יחידת מידה חדשה'} width={440}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="שם" htmlFor="uom-name" required>
          <Input id="uom-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="משטח" />
        </Field>
        <Field
          label="קוד"
          htmlFor="uom-code"
          required
          hint={cur ? 'הקוד קבוע: מוצרים ומסמכים מפנים אליו.' : 'אותיות אנגליות קטנות וקו תחתון, למשל pallet. אי אפשר לשנות אחר כך.'}
        >
          <Input
            id="uom-code"
            dir="ltr"
            className="text-end"
            value={code}
            disabled={!!cur}
            onChange={(e) => setCode(e.target.value.toLowerCase().replace(/[^a-z_]/g, '').slice(0, 16))}
          />
        </Field>
        <Field label="ספרות אחרי הנקודה" htmlFor="uom-precision" hint="0 ליחידות שנספרות שלמות; 3 לק״ג, למשל.">
          <Select id="uom-precision" className="w-32" value={String(precision)} onChange={(e) => setPrecision(Number(e.target.value))}>
            {[0, 1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </Field>
        <label className="flex items-center gap-3 text-[14px]">
          <Toggle label="יחידת משקל" checked={isWeight} onChange={setIsWeight} />
          יחידת משקל (שוקלים, לא סופרים)
        </label>
        <div className="flex flex-row-reverse justify-start gap-2 pt-2">
          <Button type="submit" variant="primary" disabled={!name.trim() || !code} loading={save.isPending}>
            {cur ? 'שמור' : 'הוסף יחידה'}
          </Button>
          <ModalClose asChild>
            <Button type="button" variant="quiet">
              ביטול
            </Button>
          </ModalClose>
        </div>
      </form>
    </Modal>
  );
}

/* ── Adjustment reasons: the owners extend the list (02 §7.4) ──────── */

function ReasonsTab() {
  const reasons = useReasons();
  const qc = useQueryClient();
  /** 'new', the reason being edited, or null (closed). The code is the reason's identity: set once. */
  const [editing, setEditing] = useState<Reason | 'new' | null>(null);
  const cur = editing && editing !== 'new' ? editing : null;
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [needsNote, setNeedsNote] = useState(false);
  const open = (r: Reason | 'new') => {
    setEditing(r);
    setName(r === 'new' ? '' : r.name_he);
    setCode(r === 'new' ? '' : r.code);
    setNeedsNote(r === 'new' ? false : r.requires_note);
  };
  const refresh = () => qc.invalidateQueries({ queryKey: ['adjustment-reasons'] });
  const create = useMutation({
    mutationFn: () =>
      cur
        ? unwrap(
            api.PATCH('/api/v1/adjustment-reasons/{code}', {
              params: { path: { code: cur.code } },
              body: { name_he: name.trim(), requires_note: needsNote } as never,
            }),
          )
        : unwrap(
            api.POST('/api/v1/adjustment-reasons', {
              body: { code, name_he: name.trim(), requires_note: needsNote, sort: (reasons.data?.length ?? 0) + 1 } as never,
            }),
          ),
    onSuccess: () => {
      refresh();
      setEditing(null);
      toast.success(cur ? 'הסיבה עודכנה' : 'הסיבה נוספה');
    },
    onError: (e) => toast.error(errText(e, cur ? 'העדכון נכשל.' : 'ההוספה נכשלה.')),
  });
  const toggle = useMutation({
    mutationFn: ({ c, body }: { c: string; body: Record<string, unknown> }) =>
      unwrap(api.PATCH('/api/v1/adjustment-reasons/{code}', { params: { path: { code: c } }, body: body as never })),
    onSuccess: refresh,
    onError: (e) => toast.error(errText(e, 'השינוי נכשל.')),
  });
  const columns: Column<Reason>[] = [
    {
      id: 'active',
      header: 'פעילה',
      className: 'w-20',
      cell: (r) => (
        <Toggle label={`${r.name_he} פעילה`} checked={r.is_active} onChange={(v) => toggle.mutate({ c: r.code, body: { is_active: v } })} />
      ),
    },
    {
      id: 'name',
      header: 'סיבה',
      // Name, code and note requirement in one cell: three narrow columns wrapped the names on a phone.
      cell: (r) => (
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className={cx('text-[14.5px] font-medium', !r.is_active && 'text-ink-2')}>{r.name_he}</span>
            {r.requires_note && <Chip>דורשת הערה</Chip>}
            {!r.is_active && <span className="text-[12.5px] text-ink-3">כבויה, לא תוצע בהתאמה חדשה</span>}
          </div>
          <div className="text-[12.5px] text-ink-3">
            <bdi dir="ltr">{r.code}</bdi>
          </div>
        </div>
      ),
    },
  ];
  return (
    <div id="reasons">
      <TabHeader
        title="סיבות התאמה"
        text="כל התאמת מלאי נרשמת עם אחת הסיבות האלה. סיבה שכבר בשימוש אפשר לכבות, לא למחוק."
        aside={
          <Button id="reason-new" size="s" icon={<Plus className="size-4" />} onClick={() => open('new')}>
            סיבה חדשה
          </Button>
        }
      />
      <DataTable
        label="סיבות התאמה"
        rows={reasons.data}
        columns={columns}
        rowKey={(r) => r.code}
        loading={reasons.isLoading}
        error={reasons.error}
        onRetry={() => reasons.refetch()}
        pageSize={0}
        stickyHeader={false}
        empty="עוד אין סיבות התאמה. בלי סיבה אי אפשר לרשום התאמת מלאי."
        emptyAction={
          <Button size="s" variant="primary" icon={<Plus className="size-4" />} onClick={() => open('new')}>
            הוסף סיבה ראשונה
          </Button>
        }
        rowClassName={(r) => (r.is_active ? undefined : 'bg-mist/30')}
        rowActions={(r) => (
          <IconButton size="s" label={`ערוך ${r.name_he}`} onClick={() => open(r)}>
            <Pencil className="size-4" />
          </IconButton>
        )}
      />
      <Modal open={editing !== null} onOpenChange={(o) => !o && setEditing(null)} title={cur ? 'עריכת סיבת התאמה' : 'סיבת התאמה חדשה'} width={440}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Field label="שם" htmlFor="rs-name" required>
            <Input id="rs-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="החזרה מלקוח" />
          </Field>
          <Field
            label="קוד"
            htmlFor="rs-code"
            required
            hint={cur ? 'הקוד נשמר בכל התאמה שנרשמה, ולכן אי אפשר לשנות אותו.' : 'אותיות אנגליות קטנות וקו תחתון, למשל customer_return'}
          >
            <Input
              id="rs-code"
              dir="ltr"
              disabled={!!cur}
              value={code}
              onChange={(e) => setCode(e.target.value.toLowerCase().replace(/[^a-z_]/g, ''))}
              className="text-end"
            />
          </Field>
          <label className="flex items-center gap-3 text-[14px]">
            <Toggle label="דורשת הערה" checked={needsNote} onChange={setNeedsNote} />
            דורשת הערה חופשית
          </label>
          <div className="flex flex-row-reverse justify-start gap-2 pt-2">
            <Button type="submit" variant="primary" disabled={!name.trim() || !code} loading={create.isPending}>
              {cur ? 'שמור' : 'הוסף סיבה'}
            </Button>
            <ModalClose asChild>
              <Button type="button" variant="quiet">
                ביטול
              </Button>
            </ModalClose>
          </div>
        </form>
      </Modal>
    </div>
  );
}

/* ── Users and permissions (SET-2): honest placeholder until R2 ────── */

function UsersTab() {
  const coming: [string, string][] = [
    ['רשימת משתמשים', 'מי עובד במערכת, באיזה תפקיד ומתי נכנס לאחרונה. משתמש שעזב משביתים, והפעולות שלו נשארות ביומן.'],
    ['הזמנת משתמש', 'הזמנה במייל; המוזמן קובע סיסמה, מפעיל אימות דו-שלבי ומקבל קודי שחזור.'],
    ['תפקידים', 'בעלים: הכול חוץ מיכולות ומשתמשים. מנהל מערכת: הכול, כולל המסך הזה.'],
    ['חיבורים פעילים', 'רשימת המכשירים המחוברים, והתנתקות מכולם בלחיצה.'],
    ['שחזור גישה', 'קוד שחזור, או קישור איפוס חד-פעמי שהמנהל שולח.'],
  ];
  return (
    <section id="users" aria-labelledby="users-h" className="rounded-m border border-line p-5">
      <div className="flex flex-wrap items-center gap-3">
        <Users className="size-5 text-ink-2" aria-hidden />
        <h2 id="users-h" className="text-title-s font-semibold">
          משתמשים והרשאות
        </h2>
        <Chip tone="signal">בקרוב</Chip>
      </div>
      <p className="mt-2 max-w-[60ch] text-[13.5px] text-ink-2">
        כרגע יש משתמש אחד, ומנהל ההתקנה עובד בשמו. כל פעולה כבר נרשמת ביומן עם המשתמש שביצע אותה, כך שכשיתווספו
        משתמשים, ההיסטוריה תהיה מלאה. בשלב הבא יופיעו כאן:
      </p>
      <ul className="mt-4 space-y-3">
        {coming.map(([t, d]) => (
          <li key={t} className="flex items-start gap-3">
            <span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-ink-3" />
            <div>
              <div className="text-[14px] font-medium">{t}</div>
              <div className="text-[13px] text-ink-2">{d}</div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ── Rebuild-and-compare (02 §8): the ledger is the truth ──────────── */

function LedgerTab() {
  const checks = useBalanceChecks();
  const items = useAllItems().data ?? [];
  const qc = useQueryClient();
  const health = useQuery({ queryKey: ['health'], queryFn: () => unwrap(api.GET('/api/v1/health')) });
  const [allChecks, setAllChecks] = useState(false);
  const last = latestCheck(checks.data);
  const sortedChecks = newestFirst(checks.data ?? []);
  const shownChecks = allChecks ? sortedChecks : sortedChecks.slice(0, LEDGER_RECENT);
  const run = useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/admin/ledger/rebuild')),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['ledger-checks'] });
      const n = (r as { drift_count: number }).drift_count;
      if (n) toast.error(`נמצאו ${n} פערים בין היתרות לתנועות`);
      else toast.success('היתרות תואמות את התנועות במלואן');
    },
    onError: (e) => toast.error(errText(e, 'הבדיקה נכשלה.')),
  });
  const name = (id: string) => items.find((i) => i.id === id)?.name_he.split(',')[0] ?? id.slice(0, 8);
  return (
    <div id="ledger" className="space-y-5">
      <TabHeader
        title="בדיקת יתרות מול התנועות"
        text="מחשב מחדש כל יתרה מכל התנועות שנרשמו ומשווה ליתרה השמורה. הבדיקה רק קוראת ולא משנה דבר; אם יש פער, הערך שחושב מהתנועות הוא הנכון."
        aside={
          <Button variant="primary" icon={<ShieldCheck className="size-4" />} loading={run.isPending} onClick={() => run.mutate()}>
            הרץ בדיקה
          </Button>
        }
      />
      {last && <LedgerVerdict check={last} />}
      {checks.isLoading ? (
        <Skeleton className="h-32" />
      ) : !checks.data?.length ? (
        <EmptyState
          text={
            <>
              <span className="block font-medium text-ink">עוד לא הורצה בדיקה.</span>
              <span className="mt-1 block text-[13.5px]">כדאי להריץ אחרי ייבוא נתונים, או כשיתרה נראית לא נכונה. ״הרץ בדיקה״ למעלה, וזה לוקח כמה שניות.</span>
            </>
          }
        />
      ) : (
        <>
        <h3 className="text-[14px] font-semibold">בדיקות קודמות</h3>
        <ol className="divide-y divide-line rounded-m border border-line">
          {shownChecks.map((c) => (
            <li key={c.id} className="px-4 py-3">
              <div className="flex items-center gap-3">
                {c.drift_count ? (
                  <TriangleAlert className="size-4 text-danger" aria-hidden />
                ) : (
                  <Check className="size-4 text-bag" aria-hidden />
                )}
                <span className="tnum text-[14px]">{fmtDateTime(c.run_at)}</span>
                <span className={cx('text-[14px]', c.drift_count ? 'font-medium text-danger' : 'text-ink-2')}>
                  {c.drift_count ? `${c.drift_count} פערים` : 'תואם'}
                </span>
              </div>
              {c.drift.length > 0 && (
                <table className="dt dense mt-2">
                  <thead>
                    <tr>
                      <th scope="col">מוצר</th>
                      <th scope="col" className="num">
                        לפי התנועות (נכון)
                      </th>
                      <th scope="col" className="num">
                        יתרה שמורה
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.drift.map((d, i) => (
                      <tr key={i}>
                        <td>{name(d.item_id)}</td>
                        <td className="num font-medium">{fmtNum(d.ledger_on_hand)}</td>
                        <td className="num text-danger">{fmtNum(d.balance_on_hand)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </li>
          ))}
        </ol>
        </>
      )}
      {!allChecks && sortedChecks.length > LEDGER_RECENT && (
        <Button size="s" variant="quiet" onClick={() => setAllChecks(true)}>
          הצג את כל {fmtNum(sortedChecks.length)} הבדיקות
        </Button>
      )}
      <p className="text-[12.5px] text-ink-3">
        שרת:{' '}
        {health.data ? (
          <>
            פעיל, גרסה <bdi dir="ltr">{(health.data as { version: string }).version}</bdi>
          </>
        ) : (
          '…'
        )}
      </p>
    </div>
  );
}

/* ── User guide: show / hide, progress, jump to a chapter, restart ─── */

function GuideTab() {
  const { state, act, pct } = useGuide();
  const [confirmReset, setConfirmReset] = useState(false);
  const shown = !state.hidden;
  const at = state.stepId ? ORDER.indexOf(state.stepId) + 1 : 0;
  const started = state.seen.length > 0;
  const status =
    state.status === 'done'
      ? 'סיימתם את המדריך.'
      : started
        ? `עצרתם בשלב ${at} מתוך ${ORDER.length}.`
        : 'עוד לא התחלתם.';
  return (
    <section id="guide" aria-label="מדריך למשתמש" className="space-y-6">
      <TabHeader title="מדריך למשתמש" text="סיור מודרך בכל מסך, צעד אחר צעד. הדף נשאר פעיל בזמן הסיור, ואפשר לעצור ולהמשיך מאותו מקום." />
      <div className="rounded-m border border-line p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 className="text-[15px] font-semibold">התקדמות</h3>
            <p className="mt-1 text-[13.5px] text-ink-2">{status}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              icon={<Play className="size-4" />}
              onClick={() => act({ type: started && state.status !== 'done' ? 'resume' : 'start' })}
            >
              {started && state.status !== 'done' ? 'המשך מהמקום שעצרתי' : 'התחל את המדריך'}
            </Button>
            {started && (
              <Button variant="quiet" icon={<RotateCcw className="size-4" />} onClick={() => setConfirmReset(true)}>
                התחל מחדש
              </Button>
            )}
          </div>
        </div>
        <div className="mt-4 flex items-center gap-3">
          <div
            className="h-1.5 flex-1 overflow-hidden rounded-full bg-mist"
            role="progressbar"
            aria-label="התקדמות במדריך"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
          >
            <div className="h-full rounded-full bg-bag" style={{ width: `${pct}%` }} />
          </div>
          <span className="tnum text-[12.5px] text-ink-2">{fmtNum(pct)}%</span>
        </div>
      </div>

      <ul className="rounded-m border border-line">
        <li className="flex items-start gap-3.5 px-4 py-3.5">
          <div className="min-w-0 flex-1">
            <label htmlFor="guide-shown" className="block cursor-pointer text-[14.5px] font-medium">
              הצג את המדריך
            </label>
            <div className="text-[13px] text-ink-2">
              כשדלוק: כפתור המדריך בראש המסך, והצעה להמשיך כשהמדריך בהשהיה. כיבוי מסתיר בלבד, וההתקדמות נשמרת. ההגדרה נשמרת במכשיר הזה.
            </div>
          </div>
          <div className="mt-1">
            <Toggle id="guide-shown" label="הצג את המדריך" checked={shown} onChange={(v) => act({ type: v ? 'show' : 'hide' })} />
          </div>
        </li>
      </ul>

      <div>
        <h3 className="mb-1 text-[15px] font-semibold">פרקים</h3>
        <p className="mb-3 text-[13px] text-ink-2">לחיצה על פרק פותחת את המדריך בתחילתו ומעבירה למסך שלו.</p>
        <div className="rounded-m border border-line p-1">
          <ChapterList seen={state.seen} current={state.stepId} onPick={(id) => act({ type: 'start', stepId: id })} />
        </div>
      </div>

      <ConfirmDialog
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title="להתחיל את המדריך מחדש?"
        body="סימוני ההתקדמות יימחקו והמדריך ייפתח בשלב הראשון."
        confirm="התחל מחדש"
        onConfirm={() => {
          setConfirmReset(false);
          act({ type: 'reset' });
          act({ type: 'start' });
        }}
      />
    </section>
  );
}
