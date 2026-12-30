import { useEffect, useState } from 'react';

/** Space kept clear above the floor on a phone: the search bar and chips. */
export const PHONE_TOP_PAD = 104;

export const FAB_HINT_KEY = 'pplus.warehouse.fabhint.v1';

/**
 * True where the map takes the map-app layout (full screen, a slim bar, chips and a bottom sheet):
 * a phone in portrait, a phone turned to landscape (short and wide), and a touch tablet. A mouse and
 * keyboard window keeps the desktop layout however narrow it is, from 768 px up. Follows the window.
 */
export const COMPACT_QUERY = '(max-width: 767px), (pointer: coarse) and (max-height: 500px), (pointer: coarse) and (max-width: 1199px)';
export function useCompact() {
  const [compact, setCompact] = useState(() => typeof window !== 'undefined' && window.matchMedia(COMPACT_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(COMPACT_QUERY);
    const on = () => setCompact(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return compact;
}
