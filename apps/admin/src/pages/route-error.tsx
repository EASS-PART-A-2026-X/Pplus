import { isRouteErrorResponse, Link, useLocation, useRouteError } from 'react-router';

/**
 * What a screen shows when it crashes while rendering, or when its code could not be loaded (a stale
 * tab after a new release, a dropped connection). It renders inside the shell, so the menu still
 * works, and offers the one thing that usually fixes it: reload.
 */
export function RouteError() {
  const error = useRouteError();
  const { pathname } = useLocation();
  // A lazy chunk or module that no longer exists: the open tab is older than the server.
  const stale = error instanceof Error && /dynamically imported module|Importing a module script failed|is not defined|Loading chunk/i.test(error.message);
  const detail = isRouteErrorResponse(error) ? `${error.status} ${error.statusText}` : error instanceof Error ? error.message : String(error);

  return (
    <div role="alert" data-route-error className="mx-auto max-w-[720px] pt-10">
      <h1 className="mb-2 text-title-l font-semibold">משהו השתבש במסך הזה</h1>
      <p className="mb-5 text-[15px] text-ink-2">
        {stale ? 'ייתכן שהעמוד פתוח מגרסה ישנה. רענון הדף בדרך כלל פותר את זה.' : 'המסך לא הצליח להיטען. הנתונים שלכם לא נפגעו; אפשר לנסות שוב.'}
      </p>
      <div className="mb-6 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="inline-flex h-10 items-center rounded-s bg-bag px-4 text-[14px] font-medium text-on-accent hover:bg-bag-hover"
        >
          רענון הדף
        </button>
        <Link to="/today" className="inline-flex h-10 items-center rounded-s border border-control px-4 text-[14px] font-medium text-ink hover:bg-mist">
          חזרה להיום
        </Link>
      </div>
      <details className="text-[13px] text-ink-2">
        <summary className="cursor-pointer">פרטים טכניים</summary>
        <p className="ltr mt-2 break-words">
          {pathname}: {detail}
        </p>
      </details>
    </div>
  );
}
