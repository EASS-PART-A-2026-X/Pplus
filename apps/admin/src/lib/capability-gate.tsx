import { Lock } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { Capability } from '@/api/client';
import { useShape } from '@/api/hooks';
import { CAPABILITY } from '@/lib/labels';

/**
 * Screens that exist only while a capability is on. One table drives the sidebar, the command
 * palette, the G/N shortcuts, the 404 search and the routes themselves, so turning a capability off
 * hides a screen everywhere at once (and a bookmarked URL explains why instead of half-working).
 */
const GATED: readonly [prefix: string, cap: Capability][] = [
  ['/suppliers', 'suppliers'],
  ['/transfers', 'locations'],
];

/** The capability a path needs, or null. */
export function capabilityFor(path: string): Capability | null {
  const hit = GATED.find(([p]) => path === p || path.startsWith(`${p}/`) || path.startsWith(`${p}?`));
  return hit ? hit[1] : null;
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

/** Route wrapper: renders the screen, or a short explanation with a link to switch the capability on. */
export function RequireCapability({ cap, children }: { cap: Capability; children: ReactNode }) {
  const caps = useShape().data?.capabilities;
  if (!caps || caps.includes(cap)) return <>{children}</>;
  return (
    <div className="page mx-auto max-w-[560px] pt-10 text-center" data-capability-off={cap}>
      <Lock className="mx-auto mb-4 size-8 text-ink-3" aria-hidden />
      <h1 className="mb-2 text-title-l font-semibold">המסך כבוי</h1>
      <p className="mb-6 text-[15px] text-ink-2">
        המסך הזה שייך ליכולת „{CAPABILITY[cap].name}”, שכבויה בעסק הזה. הנתונים נשמרים וחוזרים כשמדליקים אותה.
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <Link
          to={`/settings/profile#cap-${cap}`}
          className="inline-flex h-10 items-center rounded-s bg-bag px-4 text-[14px] font-medium text-on-accent"
        >
          להגדרות היכולות
        </Link>
        <Link to="/today" className="inline-flex h-10 items-center rounded-s border border-control px-4 text-[14px] text-ink">
          להיום
        </Link>
      </div>
    </div>
  );
}
