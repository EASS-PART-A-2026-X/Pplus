import {
  Boxes,
  CircleCheck,
  Gauge,
  Layers,
  PackageX,
  Pencil,
  TrendingDown,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { BidiText } from '@/components/bidi';
import { Button } from '@/components/ui';
import { cx } from '@/lib/cx';
import { fmtCells, fmtNum, fmtQty } from '@/lib/format';
import { fillOf, type Layout, type Placement, type StockMap } from './model';

/*
 * The side panel as an inspector: a row of icon tabs (one word under each icon, a count where it
 * matters) and one topic per tab, instead of one long column of cards. Selecting something on the
 * map shows its details under the same tabs; choosing a tab goes back to that topic.
 */

export interface PanelTab {
  id: string;
  label: string;
  icon: LucideIcon;
  /** A count shown on the icon (e.g. alerts, products waiting for a place). 0 hides it. */
  badge?: number;
  /** 'signal' badges are amber (needs attention); the rest are quiet. */
  tone?: 'signal' | 'quiet';
  /** Which mode the tab belongs to; both when omitted. */
  modes?: ('view' | 'edit')[];
  content: ReactNode;
}

/** The last tab chosen, per mode, kept on this device. */
export function useStoredTab(key: string, fallback: string) {
  const [tab, setTab] = useState(() => {
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  });
  const set = (t: string) => {
    setTab(t);
    try {
      localStorage.setItem(key, t);
    } catch {
      // private mode: the choice lasts for this visit only
    }
  };
  return [tab, set] as const;
}

export function InspectorTabs({
  tabs,
  active,
  onChange,
  label,
}: {
  tabs: PanelTab[];
  active: string;
  onChange: (id: string) => void;
  label: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = tabs.findIndex((t) => t.id === active);
    // RTL: the next tab is to the left.
    const step = e.key === 'ArrowLeft' ? 1 : e.key === 'ArrowRight' ? -1 : 0;
    let next = i;
    if (step) next = (i + step + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    else return;
    e.preventDefault();
    onChange(tabs[next]!.id);
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className="wh-tabs" onKeyDown={onKey}>
      {tabs.map((t, i) => {
        const Icon = t.icon;
        const on = t.id === active;
        return (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`wh-tab-${t.id}`}
            aria-selected={on}
            aria-controls="wh-tabpanel"
            tabIndex={on ? 0 : -1}
            title={t.label}
            onClick={() => onChange(t.id)}
            className="wh-tab"
          >
            <span className="relative">
              <Icon className="size-5" strokeWidth={on ? 2.1 : 1.8} aria-hidden />
              {!!t.badge && (
                <span className={cx('wh-tab-badge', t.tone === 'signal' && 'is-signal')} aria-label={`${t.badge}`}>
                  {t.badge > 99 ? '99+' : t.badge}
                </span>
              )}
            </span>
            <span className="wh-tab-label">{t.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ── Building blocks ───────────────────────────────────────────────────── */

export function Section({
  icon: Icon,
  title,
  action,
  children,
  label,
  className,
}: {
  icon?: LucideIcon;
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  /** Accessible name of the region (defaults to the title when it is text). */
  label?: string;
  className?: string;
}) {
  return (
    <section
      aria-label={label ?? (typeof title === 'string' ? title : undefined)}
      className={cx('rounded-m border border-line bg-paper', className)}
    >
      {(title || action) && (
        <div className="flex min-h-11 items-center gap-2 px-3 pt-2">
          {Icon && (
            <span className="wh-ico-chip" aria-hidden>
              <Icon className="size-4" />
            </span>
          )}
          <h2 className="min-w-0 flex-1 truncate text-[14px] font-semibold text-ink">{title}</h2>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

function Bar({ ratio, color }: { ratio: number; color?: string }) {
  return (
    <span className="block h-1.5 overflow-hidden rounded-full bg-mist" aria-hidden>
      <span
        className="block h-full rounded-full bg-bag transition-[width] duration-300"
        style={{ width: `${Math.round(Math.min(1, ratio) * 100)}%`, background: color }}
      />
    </span>
  );
}

/* ── Overview: three figures with icons ────────────────────────────────── */

export function KpiTiles({
  layout,
  stock,
  unplaced,
  low,
  onAlerts,
}: {
  layout: Layout;
  stock: StockMap;
  unplaced: number;
  low: number;
  onAlerts: () => void;
}) {
  const all = fillOf(layout, stock, layout.racks);
  const tiles: { icon: LucideIcon; label: string; value: string; hint: string; tone?: 'signal'; go?: () => void }[] = [
    { icon: Gauge, label: 'תפוסה', value: `${Math.round(all.ratio * 100)}%`, hint: `${fmtNum(all.occupied)} מתוך ${fmtNum(all.slots)} תאים` },
    { icon: PackageX, label: 'לא משובצים', value: fmtNum(unplaced), hint: 'מוצרים במלאי בלי מקום במפה', tone: unplaced ? 'signal' : undefined, go: unplaced ? onAlerts : undefined },
    { icon: TrendingDown, label: 'מלאי נמוך', value: fmtNum(low), hint: 'מתחת לנקודת ההזמנה', tone: low ? 'signal' : undefined, go: low ? onAlerts : undefined },
  ];
  // One summary row (~56 px): icon, figure and label side by side, in a single bordered strip.
  return (
    <div role="group" aria-label="סיכום המחסן" className="wh-kpi-row">
      {tiles.map((t) => {
        const Icon = t.icon;
        const body = (
          <>
            <span className={cx('wh-ico-chip', t.tone === 'signal' && 'is-signal')} aria-hidden>
              <Icon className="size-4" />
            </span>
            <span className="min-w-0">
              <span className={cx('tnum block text-[18px] leading-6 font-semibold', t.tone === 'signal' ? 'text-signal' : 'text-ink')}>
                {t.value}
              </span>
              <span className="block truncate text-[12px] leading-4 text-ink-2">{t.label}</span>
            </span>
          </>
        );
        return t.go ? (
          <button key={t.label} type="button" title={t.hint} onClick={t.go} className="wh-kpi hover:bg-mist">
            {body}
          </button>
        ) : (
          <div key={t.label} title={t.hint} className="wh-kpi">
            {body}
          </div>
        );
      })}
    </div>
  );
}

/* ── Zones and their racks ─────────────────────────────────────────────── */

export function ZonesRacks({
  layout,
  stock,
  onZone,
  onRack,
}: {
  layout: Layout;
  stock: StockMap;
  onZone: (id: string) => void;
  onRack: (id: string) => void;
}) {
  return (
    <Section icon={Layers} title="אזורים ומדפים">
      <ul className="pb-1">
        {layout.zones.map((z) => {
          const racks = layout.racks.filter((r) => r.zoneId === z.id);
          const f = fillOf(layout, stock, racks);
          return (
            <li key={z.id} className="border-t border-line px-3 py-2.5 first:border-t-0">
              <button
                type="button"
                onClick={() => onZone(z.id)}
                title={`הצג את ${z.name} במפה`}
                className="-mx-1.5 flex w-[calc(100%+0.75rem)] items-center gap-2 rounded-s px-1.5 py-1 text-start hover:bg-mist"
              >
                <span className="size-3 shrink-0 rounded-[3px]" style={{ background: z.color }} aria-hidden />
                <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{z.name}</span>
                <span className="tnum text-[12.5px] text-ink-2" title="תאים תפוסים">
                  {fmtNum(f.occupied)}/{fmtNum(f.slots)}
                </span>
              </button>
              <div className="mt-1">
                <Bar ratio={f.ratio} color={z.color} />
              </div>
              {racks.length > 0 && (
                // Rack codes read as a quiet row of links (a wall of bordered chips was louder than the zones they belong to).
                <div className="-mx-1.5 mt-1.5 flex flex-wrap gap-x-0.5">
                  {racks.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => onRack(r.id)}
                      title={`הצג את ${r.code} במפה`}
                      className="ltr tnum h-7 rounded-s px-1.5 text-[12.5px] font-medium text-ink-2 underline-offset-2 hover:bg-mist hover:text-ink hover:underline pointer-coarse:h-9"
                    >
                      {r.code}
                    </button>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

/* ── Alerts: what needs a person ───────────────────────────────────────── */

export function Alerts({
  unplaced,
  low,
  editing,
  onHighlight,
  onPlace,
  canPlace = true,
}: {
  /** False on a phone: no way into the editor from here. */
  canPlace?: boolean;
  unplaced: Placement[];
  low: Placement[];
  editing: boolean;
  onHighlight: (id: string) => void;
  /** Opens the products-to-place tab (entering edit mode if needed). */
  onPlace: () => void;
}) {
  if (!unplaced.length && !low.length)
    return (
      <div className="flex flex-col items-center gap-2 rounded-m border border-line bg-paper px-4 py-8 text-center">
        <CircleCheck className="size-8 text-bag" aria-hidden />
        <p className="text-[14px] font-medium text-ink">הכול במקום</p>
        <p className="text-[13px] text-ink-2">אין מלאי נמוך ואין מוצרים בלי מקום.</p>
      </div>
    );
  return (
    <div className="flex flex-col gap-3">
      {low.length > 0 && (
        <Section icon={TrendingDown} title="מתחת לנקודת הזמנה" label="מלאי נמוך">
          <Rows rows={low} onPick={onHighlight} />
        </Section>
      )}
      {unplaced.length > 0 && (
        <Section
          icon={PackageX}
          title="בלי מקום במפה"
          label="במלאי, בלי מקום במפה"
          action={
            canPlace && (
              <Button size="s" icon={<Pencil className="size-3.5" />} onClick={onPlace}>
                {editing ? 'שבץ' : 'ערוך ושבץ'}
              </Button>
            )
          }
        >
          <Rows rows={unplaced} />
        </Section>
      )}
    </div>
  );
}

function Rows({ rows, onPick }: { rows: Placement[]; onPick?: (id: string) => void }) {
  return (
    <ul className="pb-1">
      {rows.slice(0, 12).map(({ item, slots }) => {
        const body = (
          <>
            <span className="min-w-0 flex-1 truncate text-[14px]">
              <BidiText text={item.name} />
            </span>
            <span className="tnum shrink-0 text-[12.5px] text-ink-2">
              {fmtQty(item.onHand, item.unit, true)}
              {slots.length > 0 && ` · ${fmtCells(slots.length)}`}
            </span>
          </>
        );
        return (
          <li key={item.id} className="border-t border-line first:border-t-0">
            {onPick ? (
              <button type="button" onClick={() => onPick(item.id)} title="הצג במפה" className="flex min-h-11 w-full items-center gap-3 px-3 text-start hover:bg-mist">
                {body}
              </button>
            ) : (
              <Link to={`/items/${item.id}`} className="flex min-h-11 items-center gap-3 px-3 hover:bg-mist">
                {body}
              </Link>
            )}
          </li>
        );
      })}
      {rows.length > 12 && <li className="border-t border-line px-3 py-2.5 text-[13px] text-ink-2">ועוד {rows.length - 12}</li>}
    </ul>
  );
}

/* ── Slot capacity (edit mode) ─────────────────────────────────────────── */

export function CapacityField({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const n = Number(text);
  const invalid = !Number.isFinite(n) || n < 1 || n > 10_000;
  return (
    <div className="flex items-center gap-3 rounded-m border border-line bg-paper px-3 py-2.5">
      <span className="wh-ico-chip" aria-hidden>
        <Boxes className="size-4" />
      </span>
      <label htmlFor="wh-cap" className="min-w-0 flex-1 text-[13.5px] text-ink" title="ביחידת התצוגה של המוצר. לפי זה המפה מחלקת את כמות המוצר בין התאים שלו.">
        כמה נכנס בתא אחד
      </label>
      <input
        id="wh-cap"
        inputMode="numeric"
        className={cx('tnum h-9 w-20 rounded-s border bg-paper px-2 text-center text-[14px]', invalid ? 'border-danger' : 'border-control')}
        value={text}
        aria-invalid={invalid}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => (invalid ? setText(String(value)) : n !== value && onChange(Math.round(n)))}
      />
    </div>
  );
}
