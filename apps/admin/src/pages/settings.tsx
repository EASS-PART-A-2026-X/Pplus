import * as Sw from '@radix-ui/react-switch';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Play, Plus, RotateCcw, ShieldCheck, TriangleAlert } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useParams } from 'react-router';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type Capability, type Rules } from '@/api/client';
import { useAllItems, useBalanceChecks, useCapabilities, useReasons, useShape } from '@/api/hooks';
import { ConfirmDialog, Modal, ModalClose } from '@/components/overlay';
import { ORDER } from '@/features/guide/content';
import { ChapterList, useGuide } from '@/features/guide/guide';
import { Button, Chip, EmptyState, Field, Input, PageHeader, Select, Skeleton } from '@/components/ui';
import { cx } from '@/lib/cx';
import { fmtDateTime, fmtNum } from '@/lib/format';
import { CAPABILITY, PROFILE } from '@/lib/labels';

const TABS = [
  ['profile', 'פרופיל ויכולות'],
  ['rules', 'כללים'],
  ['reasons', 'סיבות התאמה'],
  ['ledger', 'בדיקת יתרות'],
  ['guide', 'מדריך'],
] as const;

export function SettingsPage() {
  const { tab = 'profile' } = useParams();
  return (
    <div className="page-mid">
      <PageHeader title="הגדרות" />
      <div className="grid gap-8 md:grid-cols-[200px_1fr]">
        <nav aria-label="הגדרות" className="flex gap-1 overflow-x-auto md:flex-col">
          {TABS.map(([k, l]) => (
            <NavLink
              key={k}
              to={`/settings/${k}`}
              className={cx(
                'flex h-10 shrink-0 items-center rounded-s px-3 text-[14px] transition-colors',
                tab === k ? 'bg-mist font-semibold text-ink' : 'text-ink-2 hover:bg-mist/60 hover:text-ink',
              )}
            >
              {l}
            </NavLink>
          ))}
        </nav>
        <div className="min-w-0">
          {tab === 'profile' && <ProfileTab />}
          {tab === 'rules' && <RulesTab />}
          {tab === 'reasons' && <ReasonsTab />}
          {tab === 'ledger' && <LedgerTab />}
          {tab === 'guide' && <GuideTab />}
        </div>
      </div>
    </div>
  );
}

function Toggle({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <Sw.Root
      checked={checked}
      onCheckedChange={onChange}
      disabled={disabled}
      aria-label={label}
      className="relative h-6 w-11 shrink-0 rounded-full border border-control bg-mist transition-colors disabled:opacity-60 data-[state=checked]:border-bag data-[state=checked]:bg-bag"
    >
      <Sw.Thumb className="absolute top-[1px] start-[1px] block size-5 rounded-full bg-paper shadow-sm transition-[inset-inline-start] duration-150 data-[state=checked]:start-[21px]" />
    </Sw.Root>
  );
}

/* ── Profile and capabilities (02 §11) ─────────────────────────────── */

function ProfileTab() {
  const caps = useCapabilities();
  const qc = useQueryClient();
  const patch = useMutation({
    mutationFn: (body: { on?: Capability[]; off?: Capability[] }) => unwrap(api.PATCH('/api/v1/tenant/capabilities', { body: body as never })),
    onSuccess: (_d, body) => {
      qc.invalidateQueries({ queryKey: ['tenant'] });
      toast.success(body.off?.length ? 'היכולת כובתה. הנתונים נשמרים; רק יוסתרו.' : 'היכולת הופעלה');
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.userMessage : 'השינוי נכשל.'),
  });
  if (!caps.data) return <Skeleton className="h-96" />;
  const active = new Set(caps.data.capabilities);
  const profile = caps.data.profile;
  return (
    <div className="space-y-8">
      <section>
        <h2 className="mb-3 text-title-s font-semibold">פרופיל</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {(Object.keys(PROFILE) as (keyof typeof PROFILE)[]).map((k) => (
            <div
              key={k}
              className={cx('rounded-m border p-4', k === profile ? 'border-bag bg-bag-tint/50' : 'border-line')}
              aria-current={k === profile || undefined}
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold">{PROFILE[k].name}</span>
                {k === profile && <Check className="size-4 text-bag" aria-label="פעיל" />}
              </div>
              <p className="mt-1.5 text-[13px] leading-relaxed text-ink-2">{PROFILE[k].text}</p>
            </div>
          ))}
        </div>
        <p className="mt-2 text-[13px] text-ink-3">החלפת פרופיל נעשית בזמן ההקמה (seed). כאן מדליקים ומכבים יכולות בודדות.</p>
      </section>
      <section>
        <h2 className="mb-1 text-title-s font-semibold">יכולות</h2>
        <p className="mb-3 text-[13px] text-ink-2">כיבוי יכולת מסתיר אותה בלבד. הנתונים נשמרים וחוזרים כשמדליקים שוב.</p>
        <ul className="divide-y divide-line rounded-m border border-line">
          {(Object.keys(CAPABILITY) as Capability[]).map((c) => {
            const on = active.has(c);
            const missing = CAPABILITY[c].needs?.filter((n) => !active.has(n)) ?? [];
            return (
              <li key={c} className="flex items-start gap-4 px-4 py-3.5">
                <Toggle
                  checked={on}
                  label={CAPABILITY[c].name}
                  disabled={patch.isPending || (!on && missing.length > 0)}
                  onChange={(v) => patch.mutate(v ? { on: [c] } : { off: [c] })}
                />
                <div className="min-w-0">
                  <div className="text-[14.5px] font-medium">{CAPABILITY[c].name}</div>
                  <div className="text-[13px] text-ink-2">{CAPABILITY[c].text}</div>
                  {missing.length > 0 && !on && (
                    <div className="mt-1 text-[12.5px] text-signal">
                      דורש: {missing.map((m) => CAPABILITY[m].name).join(', ')}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

/* ── Business rules ────────────────────────────────────────────────── */

function RulesTab() {
  const shape = useShape();
  const qc = useQueryClient();
  const [r, setR] = useState<Rules | null>(null);
  useEffect(() => {
    if (shape.data) setR(shape.data.rules);
  }, [shape.data]);
  const save = useMutation({
    mutationFn: (body: Partial<Rules>) => unwrap(api.PATCH('/api/v1/tenant/rules', { body: body as never })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tenant'] });
      toast.success('הכללים נשמרו');
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.userMessage : 'השמירה נכשלה.'),
  });
  if (!r || !shape.data) return <Skeleton className="h-96" />;
  const dirty = JSON.stringify(r) !== JSON.stringify(shape.data.rules);
  const row = (title: string, text: ReactNode, control: ReactNode) => (
    <li className="flex flex-wrap items-center justify-between gap-4 px-4 py-4">
      <div className="min-w-0 max-w-[52ch]">
        <div className="text-[14.5px] font-medium">{title}</div>
        <div className="text-[13px] text-ink-2">{text}</div>
      </div>
      {control}
    </li>
  );
  return (
    <div>
      <ul className="divide-y divide-line rounded-m border border-line">
        {row(
          'מלאי שלילי',
          'כשכבוי, רישום שיוריד יתרה מתחת לאפס נחסם עם הודעה. מומלץ להשאיר כבוי.',
          <Toggle label="מלאי שלילי" checked={r.allow_negative_stock} onChange={(v) => setR({ ...r, allow_negative_stock: v })} />,
        )}
        {row(
          'אישור לפני רישום',
          'זרימה של שני אנשים: טיוטה ← מאושר ← נרשם. כשכבוי, טיוטה נרשמת ישירות.',
          <Toggle
            label="אישור לפני רישום"
            checked={r.require_approval_before_post}
            onChange={(v) => setR({ ...r, require_approval_before_post: v })}
          />,
        )}
        {row(
          'אופק שריון',
          'הזמנות שמועד האספקה שלהן בטווח הזה משריינות מלאי מיד; מאוחרות יותר נחשבות ביקוש עתידי.',
          <Input numeric className="w-32" suffix="ימים" value={String(r.reservation_window_days)} onChange={(e) => setR({ ...r, reservation_window_days: Number(e.target.value) || 0 })} />,
        )}
        {row(
          'סף לספירה חוזרת',
          'הפרש בין המערכת לספירה מעל האחוז הזה מבקש לספור את השורה שוב.',
          <Input numeric className="w-32" suffix="%" value={r.count_recount_threshold_pct} onChange={(e) => setR({ ...r, count_recount_threshold_pct: e.target.value })} />,
        )}
        {row(
          'סטיית משקל מותרת',
          'בקבלה לפי ק״ג: הפרש בין המשקל לספירה בתוך הטווח הזה נחשב תקין.',
          <Input numeric className="w-32" suffix="%" value={r.weight_tolerance_pct} onChange={(e) => setR({ ...r, weight_tolerance_pct: e.target.value })} />,
        )}
        {row(
          'מדיניות נקודת הזמנה',
          'ידנית, או מחושבת מביקוש יומי × זמן אספקה + מלאי ביטחון.',
          <Select className="w-40" value={r.reorder_policy} onChange={(e) => setR({ ...r, reorder_policy: e.target.value as Rules['reorder_policy'] })}>
            <option value="manual">ידנית</option>
            <option value="computed">מחושבת</option>
          </Select>,
        )}
        {row(
          'תוקף הצעת מחיר',
          'ברירת מחדל להצעות חדשות.',
          <Input numeric className="w-32" suffix="ימים" value={String(r.quote_validity_days)} onChange={(e) => setR({ ...r, quote_validity_days: Number(e.target.value) || 0 })} />,
        )}
        {row(
          'מע״מ',
          'שיעור המע״מ בהצעות מחיר.',
          <Input numeric className="w-32" suffix="%" value={r.vat_rate} onChange={(e) => setR({ ...r, vat_rate: e.target.value })} />,
        )}
      </ul>
      <div className="mt-5 flex gap-2">
        <Button variant="primary" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate(r)}>
          שמור כללים
        </Button>
        {dirty && (
          <Button variant="quiet" onClick={() => setR(shape.data!.rules)}>
            בטל שינויים
          </Button>
        )}
      </div>
    </div>
  );
}

/* ── Adjustment reasons: the owners extend the list (02 §7.4) ──────── */

function ReasonsTab() {
  const reasons = useReasons();
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [needsNote, setNeedsNote] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['adjustment-reasons'] });
  const create = useMutation({
    mutationFn: () =>
      unwrap(
        api.POST('/api/v1/adjustment-reasons', {
          body: { code, name_he: name.trim(), requires_note: needsNote, sort: (reasons.data?.length ?? 0) + 1 } as never,
        }),
      ),
    onSuccess: () => {
      refresh();
      setAdding(false);
      setName('');
      setCode('');
      setNeedsNote(false);
      toast.success('הסיבה נוספה');
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.userMessage : 'ההוספה נכשלה.'),
  });
  const toggle = useMutation({
    mutationFn: ({ c, body }: { c: string; body: Record<string, unknown> }) =>
      unwrap(api.PATCH('/api/v1/adjustment-reasons/{code}', { params: { path: { code: c } }, body: body as never })),
    onSuccess: refresh,
    onError: (e) => toast.error(e instanceof ApiError ? e.userMessage : 'השינוי נכשל.'),
  });
  if (!reasons.data) return <Skeleton className="h-64" />;
  return (
    <div>
      <div className="mb-3 flex items-baseline justify-between">
        <p className="text-[13px] text-ink-2">כל התאמה נרשמת עם אחת הסיבות. סיבה שכבר בשימוש אפשר לכבות, לא למחוק.</p>
        <Button size="s" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
          סיבה חדשה
        </Button>
      </div>
      <ul className="divide-y divide-line rounded-m border border-line">
        {reasons.data.map((r) => (
          <li key={r.code} className="flex flex-wrap items-center gap-4 px-4 py-3">
            <Toggle
              label={`${r.name_he} פעילה`}
              checked={r.is_active}
              onChange={(v) => toggle.mutate({ c: r.code, body: { is_active: v } })}
            />
            <span className={cx('flex-1 text-[14.5px]', !r.is_active && 'text-ink-3')}>{r.name_he}</span>
            {r.requires_note && <Chip>דורשת הערה</Chip>}
            <span className="ltr text-[12.5px] text-ink-3">{r.code}</span>
          </li>
        ))}
      </ul>
      <Modal open={adding} onOpenChange={setAdding} title="סיבת התאמה חדשה" width={440}>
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
          <Field label="קוד" htmlFor="rs-code" required hint="אותיות אנגליות קטנות וקו תחתון, למשל customer_return">
            <Input
              id="rs-code"
              dir="ltr"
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
              הוסף סיבה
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

/* ── Rebuild-and-compare (02 §8): the ledger is the truth ──────────── */

function LedgerTab() {
  const checks = useBalanceChecks();
  const items = useAllItems().data ?? [];
  const qc = useQueryClient();
  const health = useQuery({ queryKey: ['health'], queryFn: () => unwrap(api.GET('/api/v1/health')) });
  const run = useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/admin/ledger/rebuild')),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['ledger-checks'] });
      const n = (r as { drift_count: number }).drift_count;
      if (n) toast.error(`נמצאו ${n} פערים בין היתרות ללדג׳ר`);
      else toast.success('היתרות תואמות את הלדג׳ר במלואן');
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.userMessage : 'הבדיקה נכשלה.'),
  });
  const name = (id: string) => items.find((i) => i.id === id)?.name_he.split(',')[0] ?? id.slice(0, 8);
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-m border border-line p-5">
        <div className="max-w-[56ch]">
          <h2 className="text-title-s font-semibold">בדיקת יתרות מול הלדג׳ר</h2>
          <p className="mt-1 text-[13.5px] text-ink-2">
            מחשב מחדש כל יתרה מכל התנועות שנרשמו ומשווה ליתרה השמורה. אם יש פער, הערך מהלדג׳ר הוא הנכון.
          </p>
        </div>
        <Button variant="primary" icon={<ShieldCheck className="size-4" />} loading={run.isPending} onClick={() => run.mutate()}>
          הרץ בדיקה
        </Button>
      </div>
      {checks.isLoading ? (
        <Skeleton className="h-32" />
      ) : !checks.data?.length ? (
        <EmptyState text="עוד לא הורצה בדיקה." />
      ) : (
        <ol className="divide-y divide-line rounded-m border border-line">
          {checks.data.map((c) => (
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
                        לפי הלדג׳ר (נכון)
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
      )}
      <p className="text-[12.5px] text-ink-3">
        שרת: {health.data ? `פעיל, גרסה ${(health.data as { version: string }).version}` : '…'}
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
    <section aria-label="מדריך למשתמש" className="space-y-6">
      <ul className="divide-y divide-line rounded-m border border-line">
        <li className="flex items-start gap-4 px-4 py-4">
          <Toggle label="הצג את המדריך" checked={shown} onChange={(v) => act({ type: v ? 'show' : 'hide' })} />
          <div className="min-w-0">
            <div className="text-[14.5px] font-medium">הצג את המדריך</div>
            <div className="text-[13px] text-ink-2">
              כשדלוק: כפתור המדריך בראש המסך, והצעה להמשיך כשהמדריך בהשהיה. כיבוי מסתיר בלבד, וההתקדמות נשמרת. ההגדרה נשמרת במכשיר הזה.
            </div>
          </div>
        </li>
      </ul>

      <div className="rounded-m border border-line p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-title-s font-semibold">התקדמות</h2>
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
        <div
          className="mt-4 h-1.5 overflow-hidden rounded-full bg-mist"
          role="progressbar"
          aria-label="התקדמות במדריך"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
        >
          <div className="h-full rounded-full bg-bag" style={{ width: `${pct}%` }} />
        </div>
      </div>

      <div>
        <h2 className="mb-1 text-title-s font-semibold">פרקים</h2>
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
