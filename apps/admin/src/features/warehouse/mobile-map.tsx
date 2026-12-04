import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { cx } from '@/lib/cx';

/*
 * The map on a phone, laid out like a map app: the map fills the screen, and everything else is a
 * light layer over it — a slim top bar, a row of chips, a few round buttons and a draggable bottom
 * sheet. Layout only: the content of the sheet is the same side panel the desktop shows.
 */

export type SheetSnap = 'peek' | 'half' | 'full';
/** Visible heights, in px, of the three snap points (peek includes the home-bar safe area). */
export type SheetGeometry = Record<SheetSnap, number>;

const ORDER: SheetSnap[] = ['peek', 'half', 'full'];

/**
 * A bottom sheet with three snap points: peek (title and count), half and 90 % of the stage. Dragged
 * by its header (with a flick it goes on to the next snap point); the header is also a button
 * (tap: peek ↔ half; arrow keys step through the snap points). It moves by transform only.
 */
export function MapSheet({
  snap,
  onSnap,
  hidden,
  label,
  title,
  count,
  onGeometry,
  onTravel,
  children,
}: {
  snap: SheetSnap;
  onSnap: (s: SheetSnap) => void;
  /** Overlays hidden: the sheet slides out of view. */
  hidden: boolean;
  /** Accessible name of the sheet (a complementary landmark). */
  label: string;
  title: ReactNode;
  count: ReactNode;
  onGeometry: (g: SheetGeometry) => void;
  /** The visible height while it moves (each drag frame, and once per snap); `animate` = a snap. */
  onTravel: (visible: number, animate: boolean) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [geo, setGeo] = useState<SheetGeometry | null>(null);
  const visible = useRef(0);
  const cb = useRef({ onGeometry, onTravel });
  cb.current = { onGeometry, onTravel };

  // Snap heights follow the stage: rotation, the browser's own bars, the safe area.
  useLayoutEffect(() => {
    const el = ref.current;
    const parent = el?.parentElement;
    const head = headRef.current;
    if (!el || !parent || !head) return;
    const measure = () => {
      const h = parent.clientHeight;
      if (!h) return;
      const safe = parseFloat(getComputedStyle(el).paddingBottom) || 0;
      const peek = Math.round(head.offsetHeight + safe);
      const half = Math.max(peek, Math.round(h * 0.5));
      const full = Math.max(half, Math.round(h * 0.9));
      setGeo((g) => (g && g.peek === peek && g.half === half && g.full === full ? g : { peek, half, full }));
    };
    measure();
    const obs = new ResizeObserver(measure);
    obs.observe(parent);
    obs.observe(head);
    return () => obs.disconnect();
  }, []);
  useEffect(() => {
    if (geo) cb.current.onGeometry(geo);
  }, [geo]);

  const place = (v: number, animate: boolean) => {
    const el = ref.current;
    if (!el || !geo) return;
    visible.current = v;
    el.classList.toggle('is-dragging', !animate);
    // Hidden: also clear of its own shadow.
    el.style.transform = `translate3d(0, ${geo.full - v + (v <= 0 ? 24 : 0)}px, 0)`;
    cb.current.onTravel(v, animate);
  };
  // It glides only when its snap point or visibility changes. Being placed the first time, or after
  // the stage changed size (rotation), it jumps: no slide in on load, nothing to chase mid-turn.
  const last = useRef<{ snap: SheetSnap; hidden: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!geo) return;
    const moved = !!last.current && (last.current.snap !== snap || last.current.hidden !== hidden);
    last.current = { snap, hidden };
    place(hidden ? 0 : geo[snap], moved);
  }, [geo, snap, hidden]);

  /* ── Drag by the header ─────────────────────────────────────────────── */
  const drag = useRef<{ id: number; y0: number; from: number; lastY: number; lastT: number; v: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!geo || (e.pointerType === 'mouse' && e.button !== 0)) return;
    drag.current = { id: e.pointerId, y0: e.clientY, from: visible.current, lastY: e.clientY, lastT: e.timeStamp, v: 0, moved: false };
    dragged.current = false;
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId || !geo) return;
    const dy = e.clientY - d.y0;
    if (!d.moved && Math.abs(dy) < 6) return;
    // Captured only once it is a drag: a tap must still reach the toggle as a click.
    if (!d.moved) e.currentTarget.setPointerCapture(e.pointerId);
    d.moved = true;
    let v = d.from - dy;
    // Past either end it follows the finger at a third of the distance.
    if (v > geo.full) v = geo.full + (v - geo.full) / 3;
    if (v < geo.peek) v = geo.peek - (geo.peek - v) / 3;
    const dt = Math.max(1, e.timeStamp - d.lastT);
    d.v = 0.6 * ((d.lastY - e.clientY) / dt) + 0.4 * d.v; // px/ms, positive = upwards
    d.lastY = e.clientY;
    d.lastT = e.timeStamp;
    place(v, false);
  };
  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (!d.moved || !geo) return;
    dragged.current = true; // the click that follows is not a tap
    // Where a flick would carry it (≈ 180 ms of travel), then the nearest snap point. A finger that
    // stopped before letting go is not a flick.
    const v = e.timeStamp - d.lastT > 80 ? 0 : d.v;
    const aim = visible.current + v * 180;
    const next = ORDER.reduce((best, s) => (Math.abs(geo[s] - aim) < Math.abs(geo[best] - aim) ? s : best), 'peek' as SheetSnap);
    if (next === snap) place(geo[snap], true);
    else onSnap(next);
  };
  const onClick = () => {
    if (dragged.current) {
      dragged.current = false;
      return;
    }
    onSnap(snap === 'peek' ? 'half' : 'peek');
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = ORDER.indexOf(snap);
    if (e.key === 'ArrowUp' && i < ORDER.length - 1) onSnap(ORDER[i + 1]!);
    else if (e.key === 'ArrowDown' && i > 0) onSnap(ORDER[i - 1]!);
    else return;
    e.preventDefault();
  };

  const open = snap !== 'peek';
  return (
    <aside
      ref={ref}
      aria-label={label}
      className={cx('wh-sheet', !geo && 'is-unmeasured', hidden && 'is-hidden')}
      style={geo ? { height: geo.full } : undefined}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open && !(e.target as HTMLElement).closest('[role=dialog],[role=menu]')) {
          e.stopPropagation();
          onSnap('peek');
          toggleRef.current?.focus();
        }
      }}
    >
      {/* The header is the handle: drag it anywhere. A tap lands on the toggle laid over it, which
          holds no text, so its name (the action) never differs from what is printed under it. */}
      <div ref={headRef} className="wh-sheet-head" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        <span className="block min-w-0 truncate text-[15px] font-semibold text-ink">{title}</span>
        <span className="block min-w-0 truncate text-[13px] text-ink-2">{count}</span>
        <button
          ref={toggleRef}
          type="button"
          className="wh-sheet-toggle"
          aria-expanded={open}
          aria-label={open ? 'מזער את לוח הפרטים' : 'פתח את לוח הפרטים'}
          aria-keyshortcuts="ArrowUp ArrowDown"
          onClick={onClick}
          onKeyDown={onKey}
        >
          <span className="wh-sheet-grip" aria-hidden />
        </button>
      </div>
      {/* Folded to peek, the content is off screen: out of the tab order and the accessibility tree too. */}
      <div className="wh-sheet-body" inert={!open || hidden} style={geo ? { paddingBottom: geo.full - geo[snap] + 16 } : undefined}>
        {children}
      </div>
    </aside>
  );
}

/**
 * Watches the person's own gestures on the map canvas (not the camera's flights): `start` when a
 * finger or the mouse starts to pan, pinch or turn, or the wheel zooms; `end` when it stops; `tap`
 * for a touch that did not move.
 */
export function useMapGestures(
  host: RefObject<HTMLElement | null>,
  on: boolean,
  handlers: { start: () => void; end: () => void; tap: () => void },
) {
  const h = useRef(handlers);
  h.current = handlers;
  useEffect(() => {
    const el = host.current;
    if (!on || !el) return;
    const pts = new Map<number, { x: number; y: number }>();
    let moving = false;
    let wheelT: ReturnType<typeof setTimeout> | undefined;
    const onCanvas = (e: Event) => !!(e.target as Element | null)?.classList?.contains('wh-canvas');
    const begin = () => {
      if (moving) return;
      moving = true;
      h.current.start();
    };
    const down = (e: globalThis.PointerEvent) => {
      if (!onCanvas(e)) return;
      if (pts.size === 0) moving = false;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size > 1) begin(); // a pinch, a twist or a two-finger tap
    };
    const move = (e: globalThis.PointerEvent) => {
      const p = pts.get(e.pointerId);
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) begin();
    };
    const up = (e: globalThis.PointerEvent) => {
      if (!pts.delete(e.pointerId) || pts.size) return;
      if (moving) h.current.end();
      else h.current.tap();
      moving = false;
    };
    const wheel = (e: WheelEvent) => {
      if (!onCanvas(e)) return;
      h.current.start();
      clearTimeout(wheelT);
      wheelT = setTimeout(() => h.current.end(), 250);
    };
    const opts = { capture: true, passive: true } as const;
    el.addEventListener('pointerdown', down, opts);
    el.addEventListener('pointermove', move, opts);
    el.addEventListener('pointerup', up, opts);
    el.addEventListener('pointercancel', up, opts);
    el.addEventListener('wheel', wheel, opts);
    return () => {
      clearTimeout(wheelT);
      el.removeEventListener('pointerdown', down, opts);
      el.removeEventListener('pointermove', move, opts);
      el.removeEventListener('pointerup', up, opts);
      el.removeEventListener('pointercancel', up, opts);
      el.removeEventListener('wheel', wheel, opts);
    };
  }, [host, on]);
}

/** A choice of one, as a row of chips. An icon chip shows its name beside the icon and keeps it as its accessible name. */
export function ChipRadios<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { id: T; label: string; icon?: ReactNode }[];
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex shrink-0 gap-1.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          aria-label={o.icon ? o.label : undefined}
          title={o.icon ? o.label : undefined}
          onClick={() => onChange(o.id)}
          className={cx('wh-chip', o.icon != null && 'is-icon', value === o.id && 'is-on')}
        >
          {o.icon ? (
            <>
              {o.icon}
              <span className="wh-chip-text" aria-hidden>
                {o.label}
              </span>
            </>
          ) : (
            o.label
          )}
        </button>
      ))}
    </div>
  );
}

/**
 * `env(safe-area-inset-*)` is only non-zero on iOS when the page asks for `viewport-fit=cover`.
 * Asked for only while the phone map is on screen, so no other screen changes.
 */
export function useViewportCover(on: boolean) {
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name=viewport]');
    if (!on || !meta || meta.content.includes('viewport-fit')) return;
    const prev = meta.content;
    meta.content = `${prev}, viewport-fit=cover`;
    return () => {
      meta.content = prev;
    };
  }, [on]);
}
