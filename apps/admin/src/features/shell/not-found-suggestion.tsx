import { ArrowLeft, CornerDownLeft } from 'lucide-react';
import { Link } from 'react-router';
import { NAV_ACTIONS } from '@/components/command-palette';
import { usePathEnabled } from '@/lib/capability-gate';

/** Levenshtein distance; the inputs are single path segments, so the quadratic table is tiny. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}

/**
 * The known screen a mistyped address most likely meant: `/reciepts` → `/receipts`, `/item/abc` →
 * `/items/abc`. Only the first segment is corrected; null when nothing is close.
 */
export function suggestPath(pathname: string, known: readonly string[]): string | null {
  const [, first = '', ...rest] = pathname.toLowerCase().split('/');
  if (!first) return null;
  const roots = [...new Set(known.map((k) => k.split('/')[1]).filter((r): r is string => !!r))];
  if (roots.includes(first)) return null;
  let best: { root: string; d: number } | null = null;
  for (const r of roots) {
    const d = distance(first, r);
    if (!best || d < best.d) best = { root: r, d };
  }
  // One wrong letter per four is a typo; more than that is a different word.
  if (!best || best.d > Math.max(1, Math.floor(best.root.length / 4))) return null;
  return ['', best.root, ...rest].join('/').replace(/\/$/, '');
}

/** The suggested address and the name of its screen, or null. The 404 page uses it to pick its primary action. */
export function useSuggestedPath(pathname: string): { to: string; name: string | undefined } | null {
  const enabled = usePathEnabled();
  const known = NAV_ACTIONS.filter((a) => enabled(a.to)).map((a) => a.to);
  const to = suggestPath(pathname, known);
  if (!to) return null;
  const root = `/${to.split('/')[1]}`;
  return { to, name: NAV_ACTIONS.find((a) => a.to === root)?.label };
}

/** "Did you mean …" on the 404, so a one-letter typo is one tap from the right screen. */
export function NotFoundSuggestion({ pathname }: { pathname: string }) {
  const hit = useSuggestedPath(pathname);
  if (!hit) return null;
  return (
    <Link
      to={hit.to}
      className="group mt-7 flex w-full items-center gap-3 rounded-m border border-bag/40 bg-bag-tint px-4 py-3.5 text-start text-ink transition-colors hover:border-bag"
    >
      <CornerDownLeft className="size-5 shrink-0 text-bag" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold">התכוונת ל{hit.name ? `מסך ${hit.name}` : 'כתובת הזו'}?</span>
        <span className="block truncate text-[13px] text-ink-2">
          <bdi dir="ltr" className="font-mono">
            {hit.to}
          </bdi>
        </span>
      </span>
      <span className="inline-flex shrink-0 items-center gap-1 text-[14px] font-medium text-bag group-hover:underline">
        עבור לשם
        <ArrowLeft className="size-4" aria-hidden />
      </span>
    </Link>
  );
}
