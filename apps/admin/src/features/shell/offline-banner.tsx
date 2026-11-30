import { Wifi, WifiOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cx } from '@/lib/cx';

const isOnline = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false);

/**
 * A strip under the top bar while the browser has no network, and a short "back online" note when
 * it returns. On a phone in the far aisle the signal drops silently, and a document that never left
 * looks exactly like one that was saved.
 */
export function OfflineBanner() {
  const [online, setOnline] = useState(isOnline);
  const [back, setBack] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    const up = () => {
      setOnline(true);
      setBack(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setBack(false), 3000);
    };
    const down = () => {
      window.clearTimeout(timer.current);
      setBack(false);
      setOnline(false);
    };
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
      window.clearTimeout(timer.current);
    };
  }, []);

  if (online && !back) return null;
  return (
    <div
      role="status"
      className={cx(
        'no-print anim-fade flex items-center gap-2.5 border-b border-line px-4 py-2 text-[13.5px] text-ink sm:px-6 md:px-8 lg:px-10',
        online ? 'bg-bag-tint' : 'bg-signal-tint',
      )}
    >
      {online ? (
        <>
          <Wifi className="size-4 shrink-0 text-bag" aria-hidden />
          <span>החיבור חזר. אפשר להמשיך לשמור ולרשום.</span>
        </>
      ) : (
        <>
          <WifiOff className="size-4 shrink-0 text-signal" aria-hidden />
          <span>
            <span className="font-semibold">אין חיבור לרשת.</span> שינויים לא יישמרו ומסמכים לא יירשמו עד שהחיבור יחזור.
          </span>
        </>
      )}
    </div>
  );
}
