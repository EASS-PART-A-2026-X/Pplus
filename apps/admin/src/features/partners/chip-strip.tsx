import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

type Edges = { start: boolean; end: boolean; rtl: boolean };

/**
 * A row of filter chips: one scrolling line on a phone, wrapping from `sm` up. While chips are
 * cut off at an edge, that edge fades into the page so the row reads as scrollable. The fades
 * follow the reading direction (the "end" of a Hebrew row is its left side).
 */
export function ChipStrip({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState<Edges>({ start: false, end: false, rtl: true });

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    // scrollLeft is 0 at the start edge and negative in RTL: its size is the distance scrolled.
    const scrolled = Math.abs(el.scrollLeft);
    const room = el.scrollWidth - el.clientWidth;
    const next: Edges = { start: scrolled > 1, end: scrolled < room - 1, rtl: getComputedStyle(el).direction === 'rtl' };
    setEdges((prev) => (prev.start === next.start && prev.end === next.end && prev.rtl === next.rtl ? prev : next));
  }, []);

  // Chips come and go with the filters' counts and the viewport: measure after every render
  // (the setter bails out when nothing changed).
  useEffect(measure); // no deps: runs after every render
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.addEventListener('scroll', measure, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => {
      el.removeEventListener('scroll', measure);
      ro?.disconnect();
    };
  }, [measure]);

  // The fade at the end edge points toward the end (left in RTL); the one at the start, the other way.
  const fade = (edge: 'start' | 'end') => {
    const toLeft = (edge === 'end') === edges.rtl;
    return { backgroundImage: `linear-gradient(to ${toLeft ? 'left' : 'right'}, transparent, var(--color-paper) 85%)` };
  };

  return (
    <div className="relative min-w-0 max-sm:w-[calc(100vw-2rem)] sm:max-w-full" data-chip-strip="">
      <div
        ref={ref}
        className="flex items-center gap-2 overflow-x-auto [scrollbar-width:none] sm:flex-wrap sm:overflow-visible [&::-webkit-scrollbar]:hidden"
      >
        {children}
      </div>
      {edges.end && <span aria-hidden data-fade="end" className="pointer-events-none absolute inset-y-0 end-0 w-10 sm:hidden" style={fade('end')} />}
      {edges.start && <span aria-hidden data-fade="start" className="pointer-events-none absolute inset-y-0 start-0 w-10 sm:hidden" style={fade('start')} />}
    </div>
  );
}
