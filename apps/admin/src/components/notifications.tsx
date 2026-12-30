import * as P from '@radix-ui/react-popover';
import { AlertTriangle, ArrowDownToLine, Bell, FileClock, PackageX, ShieldAlert } from 'lucide-react';
import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useBalanceChecks, useDocuments, useItems, useLookups } from '@/api/hooks';
import type { BalanceCheck, DocSummary, Item } from '@/api/client';
import { cx } from '@/lib/cx';
import { fmtQty, num } from '@/lib/format';
import { DOC_KIND } from '@/lib/labels';
import { BidiText } from './bidi';

/**
 * Notification centre (G-10). Derived in the client from data the app already loads — there is no
 * notifications endpoint yet: items below their reorder point (or out of stock), drafts open more
 * than 24 hours, and a balance check that found drift. Each one links to the place that fixes it.
 * "Seen" is per device; the bell counts only what is new since the panel was last opened.
 */
export type Notice = {
  key: string;
  tone: 'danger' | 'signal' | 'neutral';
  icon: 'drift' | 'out' | 'low' | 'draft';
  title: string;
  detail: string;
  to: string;
  action?: { label: string; to: string };
};

const DAY = 86_400_000;

/** Pure: the notices for this data, most urgent first. */
export function deriveNotices(input: {
  low: Item[];
  drafts: DocSummary[];
  checks: BalanceCheck[];
  partner: Map<string, string>;
  now: number;
}): Notice[] {
  const out: Notice[] = [];
  const last = [...input.checks].sort((a, b) => b.run_at.localeCompare(a.run_at))[0];
  if (last && last.drift_count > 0)
    out.push({
      key: `drift:${last.id}`,
      tone: 'danger',
      icon: 'drift',
      title: 'בדיקת היתרות מצאה פער',
      detail: last.drift_count === 1 ? 'יתרה אחת לא תואמת את התנועות' : `${last.drift_count} יתרות לא תואמות את התנועות`,
      to: '/settings/ledger',
    });
  const low = [...input.low].sort((a, b) => num(a.stat.available) - num(b.stat.available));
  for (const it of low) {
    const out0 = num(it.stat.available) <= 0;
    out.push({
      key: `low:${it.id}`,
      tone: out0 ? 'danger' : 'signal',
      icon: out0 ? 'out' : 'low',
      title: it.name_he,
      detail: out0
        ? 'אזל מהמלאי'
        : `מתחת לנקודת הזמנה · זמין ${fmtQty(it.stat.available_display, it.display_uom_code, true)}`,
      to: `/items/${it.id}`,
      action: { label: 'צור קבלה', to: `/receipts/new?items=${it.id}` },
    });
  }
  // The summary has no created_at; a draft's occurred_at is its creation time unless someone backdated it.
  for (const d of input.drafts) {
    const age = input.now - new Date(d.occurred_at).getTime();
    if (d.status !== 'draft' || age < DAY) continue;
    const days = Math.floor(age / DAY);
    const who = d.partner_id ? input.partner.get(d.partner_id) : undefined;
    out.push({
      key: `draft:${d.id}`,
      tone: 'neutral',
      icon: 'draft',
      title: `טיוטת ${DOC_KIND[d.kind].one}${who ? ` · ${who}` : ''}`,
      detail: days === 1 ? 'פתוחה יותר מיום' : `פתוחה ${days} ימים`,
      to: `/documents/${d.id}`,
    });
  }
  return out;
}

const SEEN_KEY = 'pplus.notifications.seen.v1';
const SEEN_EVENT = 'pplus:notifications-seen';
let seenCache: { raw: string | null; set: Set<string> } = { raw: null, set: new Set() };
function readSeen(): Set<string> {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(SEEN_KEY);
  } catch {
    /* ignore */
  }
  if (raw !== seenCache.raw) {
    let list: unknown = [];
    try {
      list = JSON.parse(raw ?? '[]');
    } catch {
      /* ignore */
    }
    seenCache = { raw, set: new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []) };
  }
  return seenCache.set;
}
function markSeen(keys: string[]) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(keys));
  } catch {
    /* per-device convenience only */
  }
  window.dispatchEvent(new Event(SEEN_EVENT));
}
function subscribeSeen(cb: () => void) {
  window.addEventListener(SEEN_EVENT, cb);
  window.addEventListener('storage', cb);
  return () => {
    window.removeEventListener(SEEN_EVENT, cb);
    window.removeEventListener('storage', cb);
  };
}

export function useNotices() {
  const low = useItems({ below_reorder_point: true }).data?.items;
  const drafts = useDocuments({ status: 'draft' }).data;
  const checks = useBalanceChecks().data;
  const look = useLookups();
  return useMemo(
    () =>
      deriveNotices({
        low: low ?? [],
        drafts: drafts?.pages.flatMap((p) => p.items) ?? [],
        checks: checks ?? [],
        partner: look.partner,
        now: Date.now(),
      }),
    [low, drafts, checks, look.partner],
  );
}

const ICON: Record<Notice['icon'], ReactNode> = {
  drift: <ShieldAlert />,
  out: <PackageX />,
  low: <AlertTriangle />,
  draft: <FileClock />,
};

export function NotificationsBell() {
  const notices = useNotices();
  const seen = useSyncExternalStore(subscribeSeen, readSeen, readSeen);
  const unseen = notices.filter((n) => !seen.has(n.key)).length;
  const [open, setOpen] = useState(false);
  const [wasNew, setWasNew] = useState<Set<string>>(new Set());

  const onOpenChange = (o: boolean) => {
    setOpen(o);
    if (o) {
      // Keep the "new" dots while the panel is open; the bell resets at once.
      setWasNew(new Set(notices.filter((n) => !seen.has(n.key)).map((n) => n.key)));
      markSeen(notices.map((n) => n.key));
    }
  };

  const label = unseen ? `התראות · ${unseen} פריטים דורשים תשומת לב` : 'התראות';
  return (
    <P.Root open={open} onOpenChange={onOpenChange}>
      <P.Trigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          className="relative inline-flex size-10 items-center justify-center rounded-s text-ink-2 transition-colors hover:bg-mist hover:text-ink data-[state=open]:bg-mist"
        >
          <Bell className="size-[19px]" aria-hidden />
          {unseen > 0 && (
            <span
              aria-hidden
              className="tnum absolute top-1 end-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10.5px] font-semibold text-on-accent"
            >
              {unseen > 99 ? '99+' : unseen}
            </span>
          )}
        </button>
      </P.Trigger>
      <P.Portal>
        <P.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          aria-label="התראות"
          role="dialog"
          className="anim-pop z-50 flex max-h-[min(560px,calc(100dvh-96px))] w-[min(380px,calc(100vw-24px))] flex-col overflow-hidden rounded-m border border-line bg-paper shadow-float outline-none"
        >
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <span className="text-title-s font-semibold">התראות</span>
            <span className="tnum text-[13px] text-ink-2">
              {notices.length === 0 ? '' : notices.length === 1 ? 'התראה אחת' : `${notices.length} התראות`}
            </span>
          </div>
          {notices.length === 0 ? (
            <p className="px-4 py-8 text-center text-[14px] text-ink-2">הכול מטופל. אין מוצרים מתחת לנקודת הזמנה ואין טיוטות שממתינות.</p>
          ) : (
            <ul className="min-h-0 flex-1 overflow-y-auto py-1" aria-label="רשימת התראות">
              {notices.map((n) => (
                <li key={n.key} className="group relative flex items-start gap-3 px-4 py-2.5 hover:bg-mist">
                  <span
                    className={cx(
                      'mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-s [&_svg]:size-4',
                      n.tone === 'danger' && 'bg-danger-tint text-danger',
                      n.tone === 'signal' && 'bg-signal-tint text-signal',
                      n.tone === 'neutral' && 'bg-mist text-ink-2 group-hover:bg-paper',
                    )}
                    aria-hidden
                  >
                    {ICON[n.icon]}
                  </span>
                  <span className="min-w-0 flex-1">
                    <Link
                      to={n.to}
                      onClick={() => setOpen(false)}
                      className="block truncate text-[14px] font-medium text-ink after:absolute after:inset-0 hover:underline"
                    >
                      <BidiText text={n.title} />
                    </Link>
                    <span className="block text-[13px] text-ink-2">{n.detail}</span>
                  </span>
                  {wasNew.has(n.key) && <span className="mt-2 size-2 shrink-0 rounded-full bg-bag" aria-label="חדש" />}
                  {n.action && (
                    <Link
                      to={n.action.to}
                      onClick={() => setOpen(false)}
                      className="relative z-10 shrink-0 self-center rounded-s px-2 py-1 text-[13px] font-medium text-bag hover:bg-bag-tint"
                    >
                      {n.action.label}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
          <ReceiptForAllLow notices={notices} onDone={() => setOpen(false)} />
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}

/** Ids of the items the notices mark as low or out of stock, in the panel's order. */
export function lowItemIds(notices: readonly Notice[]): string[] {
  return notices.filter((n) => n.key.startsWith('low:')).map((n) => n.key.slice(4));
}

/**
 * One receipt draft for every low or out-of-stock item in the panel, so five low items are one tap
 * and one draft instead of five. From two items up; a single item has its own "צור קבלה" action.
 */
function ReceiptForAllLow({ notices, onDone }: { notices: readonly Notice[]; onDone: () => void }) {
  const ids = lowItemIds(notices);
  if (ids.length < 2) return null;
  return (
    <div className="border-t border-line p-2">
      <Link
        to={`/receipts/new?items=${ids.join(',')}`}
        onClick={onDone}
        className="flex h-11 items-center justify-center gap-2 rounded-s bg-bag px-4 text-[14px] font-medium text-on-accent transition-colors hover:bg-bag-hover"
      >
        <ArrowDownToLine className="size-4" aria-hidden />
        <span className="tnum">צור קבלה אחת ל־{ids.length} המוצרים החסרים</span>
      </Link>
    </div>
  );
}
