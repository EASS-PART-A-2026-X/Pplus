import { useEffect, useState } from 'react';

/** True while the media query matches. Desktop-only behaviour (split views, previews) keys off this. */
export function useMedia(query: string) {
  const [match, setMatch] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return match;
}

export const useDesktop = () => useMedia('(min-width: 1280px)');
export const useWide = () => useMedia('(min-width: 1536px)');
