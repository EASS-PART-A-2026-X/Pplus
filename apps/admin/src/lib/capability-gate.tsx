import { Check, House, LockKeyhole, ToggleRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import type { Capability } from '@/api/client';
import { useShape } from '@/api/hooks';
import { CAPABILITY } from '@/lib/labels';
import { EdgeActions, EdgeScreen, PRIMARY, SECONDARY } from '@/features/shell/edge-screen';

/**
 * Screens that exist only while a capability is on. One table drives the sidebar, the command
 * palette, the G/N shortcuts, the 404 search and the routes themselves, so turning a capability off
 * hides a screen everywhere at once (and a bookmarked URL explains why instead of half-working).
 */
const GATED: readonly [prefix: string, cap: Capability, screen: string][] = [
  ['/suppliers', 'suppliers', 'ספקים'],
  ['/transfers', 'locations', 'העברות'],
];

/**
 * What switching the capability on gives, in the owner's terms. Only what the app really does today;
 * a capability without an entry falls back to its one-line description.
 */
const GAINS: Partial<Record<Capability, string[]>> = {
  locations: [
    'העברת מלאי בין מחסנים ומדפים, במסמך אחד עם „מאיפה” ו„לאן”.',
    'מפת המחסן נשמרת בשרת, ומשותפת לכל מי שעובד במערכת.',
    'אחריה אפשר להדליק גם אצוות ותוקף.',
  ],
  suppliers: [
    'רשימת הספקים, עם המסמכים והפעילות של 90 הימים האחרונים.',
    'דף לכל ספק: אנשי קשר, ציר זמן של המסמכים, והערות.',
    '„ספקים” חוזר לתפריט הצד, לחיפוש ולקיצורי המקלדת.',
  ],
};

const match = (path: string) => GATED.find(([p]) => path === p || path.startsWith(`${p}/`) || path.startsWith(`${p}?`));

/** The capability a path needs, or null. */
export function capabilityFor(path: string): Capability | null {
  return match(path)?.[1] ?? null;
}

/**
 * `(path) => boolean`: is this screen available? While the tenant shape is still loading everything
 * counts as available, so nothing flickers away on a normal load.
 */
export function usePathEnabled(): (path: string) => boolean {
  const caps = useShape().data?.capabilities;
  return (path) => {
    const cap = capabilityFor(path);
    return !cap || !caps || caps.includes(cap);
  };
}

/** Route wrapper: renders the screen, or what it is, what switching it on gives, and a link straight to the switch. */
export function RequireCapability({ cap, children }: { cap: Capability; children: ReactNode }) {
  const caps = useShape().data?.capabilities;
  const { pathname } = useLocation();
  if (!caps || caps.includes(cap)) return <>{children}</>;
  const screen = match(pathname)?.[2];
  const name = CAPABILITY[cap].name;
  const gains = GAINS[cap] ?? [CAPABILITY[cap].text];
  return (
    <EdgeScreen
      data-capability-off={cap}
      icon={<LockKeyhole />}
      eyebrow="יכולת כבויה"
      title={screen ? `המסך „${screen}” כבוי` : 'המסך כבוי'}
      lead={
        <>
          {screen ? `„${screen}” הוא` : 'המסך הזה'} חלק מהיכולת <strong className="font-semibold text-ink">„{name}”</strong>, שכבויה בעסק הזה. מדליקים
          אותה בהגדרות, במתג אחד.
        </>
      }
    >
      <section aria-labelledby="cap-gains" className="mt-7 w-full rounded-m border border-line bg-mist/50 px-5 py-4 text-start">
        <h2 id="cap-gains" className="mb-2.5 text-[14px] font-semibold text-ink">
          מה תקבלו כשתדליקו
        </h2>
        <ul className="space-y-2">
          {gains.map((g) => (
            <li key={g} className="flex items-start gap-2.5 text-[14px] leading-relaxed text-ink">
              <span aria-hidden className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-bag-tint text-bag">
                <Check className="size-3.5" strokeWidth={2.5} />
              </span>
              {g}
            </li>
          ))}
        </ul>
      </section>
      <p className="mt-3 text-[13px] text-ink-3">שום דבר לא נמחק כשהיכולת כבויה. אפשר לכבות אותה שוב בכל רגע.</p>
      <EdgeActions>
        <Link to={`/settings/profile#cap-${cap}`} className={PRIMARY}>
          <ToggleRight aria-hidden />
          להדלקה בהגדרות
        </Link>
        <Link to="/today" className={SECONDARY}>
          <House aria-hidden />
          חזרה להיום
        </Link>
      </EdgeActions>
    </EdgeScreen>
  );
}
