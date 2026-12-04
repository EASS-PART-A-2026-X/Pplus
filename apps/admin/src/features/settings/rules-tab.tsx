import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { api, unwrap, type Rules } from '@/api/client';
import { useShape } from '@/api/hooks';
import { Button, Input, Select, Skeleton } from '@/components/ui';
import { cx } from '@/lib/cx';
import { errText, Toggle, TabHeader } from './shared';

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

export function RulesTab() {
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
