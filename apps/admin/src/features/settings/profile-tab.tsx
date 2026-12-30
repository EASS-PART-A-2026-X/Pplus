import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Boxes, Calculator, Camera, ClipboardList, FileText, Forklift, Gavel, Info, ListPlus, Lock, MapPin, MonitorSmartphone, ScanBarcode, Sparkles, Timer, Truck, Webhook, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { api, unwrap, type Capability } from '@/api/client';
import { useCapabilities } from '@/api/hooks';
import { capabilityEffect, dependents } from '@/features/settings/capability-effects';
import { CapabilityDependents, CapabilityGroups } from '@/features/settings/capability-groups';
import { Skeleton } from '@/components/ui';
import { cx } from '@/lib/cx';
import { fmtNum } from '@/lib/format';
import { useForkliftAnimation } from '@/lib/motion-prefs';
import { CAPABILITY, PROFILE } from '@/lib/labels';
import { toastUndo } from '@/lib/undo';
import { errText, Toggle, TabHeader } from './shared';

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

export function ProfileTab() {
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
