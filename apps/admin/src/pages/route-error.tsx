import { ArrowRight, Check, ChevronDown, ClipboardCopy, House, RefreshCw, RotateCw, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { isRouteErrorResponse, Link, useLocation, useNavigate, useRouteError } from 'react-router';
import { toast } from 'sonner';
import { CodeToken, EdgeActions, EdgeScreen, PRIMARY, SECONDARY } from '@/features/shell/edge-screen';

/**
 * What a screen shows when it crashes while rendering, or when its code could not be loaded (a stale
 * tab after a new release, a dropped connection). It renders inside the shell, so the menu still
 * works, and offers the one thing that usually fixes it: reload. "Back" keeps the owner's place.
 * Every crash gets a short reference code, so "it broke" in a support message points at one event;
 * "copy details" puts the code, path, time and error on the clipboard.
 */

/** A short code a person can read out over the phone: ERR-<time base36>-<4 random>. */
function makeRef() {
  const rnd = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  return `ERR-${Date.now().toString(36).slice(-6)}-${rnd}`.toUpperCase();
}

export function RouteError() {
  const error = useRouteError();
  const { pathname, key } = useLocation();
  // A lazy chunk or module that no longer exists: the open tab is older than the server.
  const stale =
    error instanceof Error && /dynamically imported module|Importing a module script failed|is not defined|Loading chunk/i.test(error.message);
  const navigate = useNavigate();
  // A previous in-app screen, or at least a browser history to step back through.
  const canGoBack = key !== 'default' || window.history.length > 1;
  const detail = isRouteErrorResponse(error) ? `${error.status} ${error.statusText}` : error instanceof Error ? error.message : String(error);
  const stack =
    error instanceof Error && error.stack
      ? error.stack
          .split('\n')
          .slice(1, 7)
          .map((l) => l.trim())
          .join('\n')
      : '';
  const [ref] = useState(makeRef);
  const [at] = useState(() => new Date().toISOString());
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText([`${ref}`, pathname, detail, at, stack].filter(Boolean).join('\n'));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
      toast.success('הפרטים הועתקו. אפשר להדביק אותם בהודעה לתמיכה.');
    } catch {
      toast.error('ההעתקה נכשלה. פתח את הפרטים הטכניים והעתק ידנית.');
    }
  };

  return (
    <EdgeScreen
      role="alert"
      data-route-error
      className="px-4"
      icon={stale ? <RefreshCw /> : <TriangleAlert />}
      tone={stale ? 'bag' : 'signal'}
      eyebrow={stale ? 'יש גרסה חדשה' : 'תקלה במסך'}
      title={stale ? 'צריך לרענן את הדף' : 'משהו השתבש במסך הזה'}
      lead={
        stale
          ? 'ייתכן שהעמוד פתוח מגרסה ישנה של המערכת. רענון יטען את הגרסה החדשה; מה שכבר נשמר לא ייפגע.'
          : 'המסך לא הצליח להיטען. הנתונים שלכם שמורים ולא נפגעו, ובדרך כלל רענון פותר את זה.'
      }
    >
      <EdgeActions>
        <button type="button" onClick={() => window.location.reload()} className={PRIMARY}>
          <RotateCw aria-hidden />
          רענון הדף
        </button>
        {canGoBack && (
          <button type="button" onClick={() => navigate(-1)} className={SECONDARY}>
            <ArrowRight aria-hidden />
            חזרה למסך הקודם
          </button>
        )}
        <Link to="/today" className={SECONDARY}>
          <House aria-hidden />
          חזרה להיום
        </Link>
      </EdgeActions>

      <div className="mt-10 w-full rounded-m border border-line text-start">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
          <span className="text-[13.5px] text-ink-2">אם זה חוזר, שלחו לתמיכה את קוד התקלה:</span>
          <CodeToken>{ref}</CodeToken>
          <button
            type="button"
            onClick={copy}
            className="ms-auto inline-flex h-9 items-center gap-1.5 rounded-s px-2.5 text-[13.5px] font-medium text-bag transition-colors hover:bg-bag-tint pointer-coarse:h-11 [&_svg]:size-4"
          >
            {copied ? <Check aria-hidden /> : <ClipboardCopy aria-hidden />}
            העתק פרטים לתמיכה
          </button>
        </div>
        <details className="group border-t border-line">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 text-[13.5px] text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
            <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
            פרטים טכניים
          </summary>
          <pre
            dir="ltr"
            className="mx-4 mb-4 max-h-64 overflow-auto rounded-s bg-mist px-3 py-2.5 text-start font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap break-words text-ink"
          >
            {`${pathname}: ${detail}\n${at}${stack ? `\n\n${stack}` : ''}`}
          </pre>
        </details>
      </div>
    </EdgeScreen>
  );
}
