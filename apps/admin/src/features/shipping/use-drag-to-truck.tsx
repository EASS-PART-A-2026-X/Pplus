import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ProductThumb } from '@/features/product-icon';
import { shortName } from '@/features/explain';
import type { Item } from '@/api/client';

/** Where a dragged product is dropped: whatever the owner calls a truck (an index, an id). */
interface Options<T> {
  enabled: boolean;
  /** The truck under the pointer (screen coordinates), or null when it is not over one. */
  dropTarget: (x: number, y: number) => T | null;
  /** The truck the lifted product is over changed (null: none, or the drag ended). */
  onOver?: (over: T | null, itemId: string) => void;
  onDrop: (over: T, itemId: string) => void;
  /** A product was lifted off the shelf. */
  onLift?: () => void;
}

type DragState<T> = { itemId: string; over: T | null };
type Pending<T> = { itemId: string; x: number; y: number; on: boolean; over: T | null; timer: number | null; pointer: number; touch: boolean };

/**
 * Drag a product onto a truck (pointer events: mouse, pen, and touch after a short hold).
 * The owner draws the shelf; this owns the gesture, the ghost's position and the click that
 * follows a drag (`suppressClick`).
 */
export function useDragToTruck<T>(options: Options<T>) {
  const [drag, setDrag] = useState<DragState<T> | null>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const lastPos = useRef({ x: 0, y: 0 });
  const dragRef = useRef<Pending<T> | null>(null);
  const suppressClick = useRef(false);
  const opts = useRef(options);
  opts.current = options;

  const moveGhost = (x: number, y: number) => {
    lastPos.current = { x, y };
    const g = ghostRef.current;
    if (g) g.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -60%) rotate(-3deg)`;
  };
  const lift = (d: Pending<T>, el?: HTMLElement) => {
    d.on = true;
    try {
      el?.setPointerCapture(d.pointer);
    } catch {
      /* the element may be gone */
    }
    navigator.vibrate?.(8);
    opts.current.onLift?.();
    setDrag({ itemId: d.itemId, over: null });
    document.body.classList.add('cursor-grabbing', 'select-none');
    moveGhost(d.x, d.y);
  };

  const startDrag = (itemId: string, e: React.PointerEvent) => {
    if (!opts.current.enabled || e.button !== 0) return;
    const touch = e.pointerType === 'touch';
    const d: Pending<T> = { itemId, x: e.clientX, y: e.clientY, on: false, over: null, timer: null, pointer: e.pointerId, touch };
    dragRef.current = d;
    if (touch) {
      // Hold to lift (the list still scrolls under a quick swipe).
      const el = e.currentTarget as HTMLElement;
      d.timer = window.setTimeout(() => {
        if (dragRef.current === d) lift(d, el);
      }, 260);
    }
  };

  useLayoutEffect(() => {
    if (drag) moveGhost(lastPos.current.x, lastPos.current.y);
  }, [drag]);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (!d.on) {
        const far = Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6;
        if (d.touch) {
          if (far && d.timer) {
            clearTimeout(d.timer);
            dragRef.current = null;
          }
          return;
        }
        if (!far) return;
        lift(d);
      }
      e.preventDefault();
      moveGhost(e.clientX, e.clientY);
      const over = opts.current.dropTarget(e.clientX, e.clientY);
      if (over !== d.over) {
        d.over = over;
        setDrag({ itemId: d.itemId, over });
        opts.current.onOver?.(over, d.itemId);
      }
    };
    const up = () => {
      const d = dragRef.current;
      dragRef.current = null;
      if (!d) return;
      if (d.timer) clearTimeout(d.timer);
      if (!d.on) return;
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false), 0);
      document.body.classList.remove('cursor-grabbing', 'select-none');
      opts.current.onOver?.(null, d.itemId);
      setDrag(null);
      if (d.over != null) {
        navigator.vibrate?.(12);
        opts.current.onDrop(d.over, d.itemId);
      }
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    // Safe: mount-only. The handlers reach everything through refs (`dragRef`, `opts`, `lastPos`) and the
    // stable `setDrag`; `lift` and `moveGhost` only use those too, so a stale closure cannot go wrong.
  }, []);

  return { drag, startDrag, ghostRef, suppressClick };
}

/** The product that follows the pointer while it is dragged. */
export function DragGhost({ item, target, ghostRef }: { item: Item | undefined; target?: ReactNode; ghostRef: React.Ref<HTMLDivElement> }) {
  return (
    <div ref={ghostRef} className="pointer-events-none fixed top-0 left-0 z-[80] flex items-center gap-2 rounded-m bg-paper px-2.5 py-1.5 text-[13px] font-semibold shadow-float will-change-transform">
      {item && <ProductThumb spec={item.spec as never} size={24} />}
      <span>{item ? shortName(item.name_he) : ''}</span>
      <span className="text-ink-3">{target}</span>
    </div>
  );
}
