import { useBalanceChecks, useCapabilities, useCategories, useReasons, useShape, useUoms } from '@/api/hooks';
import { useBusinessDetails } from '@/lib/business';
import { cx } from '@/lib/cx';
import { fmtNum, fmtWhen } from '@/lib/format';
import { CAPABILITY, PROFILE } from '@/lib/labels';
import type { SettingsTab } from '@/lib/settings-index';
import { driftText, latestCheck } from './ledger-verdict';

/*
 * The current value of each settings section, under its name in the side nav: an owner who comes back
 * once a month to check one thing sees it without opening every section.
 */

type Status = { text: string; tone?: 'signal' | 'danger' } | null;

function StatusLine({ status }: { status: Status }) {
  if (!status) return null;
  return (
    <span
      data-nav-status
      className={cx(
        'hidden truncate text-[12px] leading-tight font-normal md:block',
        status.tone === 'danger' ? 'text-danger' : status.tone === 'signal' ? 'text-signal' : 'text-ink-3',
      )}
    >
      {status.text}
    </span>
  );
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : `${fmtNum(n)} ${many}`);

function ProfileStatus() {
  const caps = useCapabilities().data;
  if (!caps) return null;
  const total = Object.keys(CAPABILITY).length;
  return <StatusLine status={{ text: `${PROFILE[caps.profile].name}, ${fmtNum(caps.capabilities.length)} מתוך ${fmtNum(total)} יכולות פעילות` }} />;
}

function BusinessStatus() {
  const biz = useBusinessDetails();
  const missing = [!biz.name.trim() && 'שם', !biz.tax_id.trim() && 'ח.פ.', !biz.address.trim() && 'כתובת'].filter(Boolean);
  if (missing.length) return <StatusLine status={{ text: `חסר: ${missing.join(', ')}`, tone: 'signal' }} />;
  return <StatusLine status={{ text: biz.name.trim() }} />;
}

function RulesStatus() {
  const rules = useShape().data?.rules;
  if (!rules) return null;
  const approval = rules.require_approval_before_post ? 'עם אישור לפני רישום' : 'רישום ישיר';
  return <StatusLine status={{ text: `מע״מ ${rules.vat_rate}%, ${approval}` }} />;
}

function CatalogStatus() {
  const cats = useCategories().data;
  const uoms = useUoms().data;
  if (!cats || !uoms) return null;
  return <StatusLine status={{ text: `${plural(cats.length, 'קטגוריה אחת', 'קטגוריות')}, ${plural(uoms.length, 'יחידה אחת', 'יחידות')}` }} />;
}

function ReasonsStatus() {
  const reasons = useReasons().data;
  if (!reasons) return null;
  const active = reasons.filter((r) => r.is_active).length;
  return <StatusLine status={{ text: plural(active, 'סיבה פעילה אחת', 'סיבות פעילות') }} />;
}

function LedgerStatus() {
  const checks = useBalanceChecks().data;
  if (!checks) return null;
  const last = latestCheck(checks);
  if (!last) return <StatusLine status={{ text: 'עוד לא נבדק', tone: 'signal' }} />;
  return (
    <StatusLine
      status={
        last.drift_count
          ? { text: `${driftText(last.drift_count)}, ${fmtWhen(last.run_at)}`, tone: 'danger' }
          : { text: `תואם, ${fmtWhen(last.run_at)}` }
      }
    />
  );
}

export function NavTabStatus({ tab }: { tab: SettingsTab }) {
  switch (tab) {
    case 'profile':
      return <ProfileStatus />;
    case 'business':
      return <BusinessStatus />;
    case 'rules':
      return <RulesStatus />;
    case 'catalog':
      return <CatalogStatus />;
    case 'reasons':
      return <ReasonsStatus />;
    case 'ledger':
      return <LedgerStatus />;
    default:
      return null;
  }
}
