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

type Density = 'comfortable' | 'compact';
const KEY = 'pplus.density';

function read(): Density {
  try {
    return localStorage.getItem(KEY) === 'compact' ? 'compact' : 'comfortable';
  } catch {
    return 'comfortable';
  }
}

/** Row density for tables, per device. Applied as data-density on <html>. */
export function useDensity() {
  const [d, setD] = useState<Density>(read);
  useEffect(() => {
    document.documentElement.dataset.density = d;
    try {
      localStorage.setItem(KEY, d);
    } catch {
      /* per-device convenience only */
    }
  }, [d]);
  return [d, setD] as const;
}
