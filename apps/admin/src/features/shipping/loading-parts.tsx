import * as DM from '@radix-ui/react-dropdown-menu';
import { ArrowUp, ChevronLeft, MapPin, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Line } from '@/features/documents/lines';
import type { Dock, SlotRef } from '@/features/warehouse/model';
import { rampLabel } from '@/features/warehouse/shipments-overlay';
import { cx } from '@/lib/cx';
import { PalletDetails } from './pallet-details';
import type { TruckSummary, Units } from './truck-summary';

/* Small pieces of the loading view: the way back, the ramp menu, the arrows to shelves off-screen, the pallet card. */

/* ── breadcrumb and ramp menu ──────────────────────────────────────────── */

export function Breadcrumb({
  site,
  dock,
  shipment,
  onBack,
  freeDocks,
  onMove,
  canMove,
}: {
  site: string;
  /** The ramp the truck stands at; null while it waits in the staging lane. */
  dock: string | null;
  shipment: string;
  onBack: () => void;
  freeDocks: Dock[];
  onMove: (dockId: string) => void;
  /** Only a draft's truck may change ramp. */
  canMove: boolean;
}) {
  return (
    <nav aria-label="מיקום" className="wh-float pointer-events-auto flex min-w-0 max-w-full items-center gap-1 px-1.5 py-1 text-[13px]">
      <button type="button" onClick={onBack} className="inline-flex h-9 items-center rounded-s px-2 font-medium text-bag hover:bg-bag-tint pointer-coarse:h-11">
        {site}
      </button>
      <ChevronLeft className="size-3.5 shrink-0 text-ink-3" aria-hidden />
      {canMove ? (
        <DM.Root dir="rtl" modal={false}>
          <DM.Trigger asChild>
            <button type="button" className="inline-flex h-9 items-center gap-1.5 rounded-s px-2 font-medium hover:bg-mist pointer-coarse:h-11" aria-label={dock ? `רמפה ${rampLabel(dock)}, העבר לרמפה אחרת` : 'ממתינה לרמפה, הקצה רמפה'}>
              <MapPin className="size-3.5 text-ink-2" aria-hidden />
              {dock ? `רמפה ${rampLabel(dock)}` : 'ממתינה לרמפה'}
            </button>
          </DM.Trigger>
          <DM.Portal>
            <DM.Content align="start" sideOffset={6} className="anim-pop z-50 min-w-48 rounded-m border border-line bg-paper p-1 shadow-float">
              <DM.Label className="px-3 py-1.5 text-[12px] text-ink-3">{dock ? 'העבר לרמפה…' : 'הקצה רמפה…'}</DM.Label>
              {freeDocks.length === 0 ? (
                <p className="px-3 py-2 text-[13px] text-ink-2">אין רמפה פנויה</p>
              ) : (
                freeDocks.map((d) => (
                  <DM.Item key={d.id} onSelect={() => onMove(d.id)} className="flex h-10 cursor-pointer items-center gap-2 rounded-s px-3 text-[14px] outline-none data-[highlighted]:bg-mist">
                    רמפה {rampLabel(d.label)}
                  </DM.Item>
                ))
              )}
            </DM.Content>
          </DM.Portal>
        </DM.Root>
      ) : (
        <span className="px-2 font-medium">{dock ? `רמפה ${rampLabel(dock)}` : 'ממתינה לרמפה'}</span>
      )}
      <ChevronLeft className="size-3.5 shrink-0 text-ink-3" aria-hidden />
      <span className="truncate px-2 font-semibold" aria-current="page">
        {shipment}
      </span>
    </nav>
  );
}

/* ── arrows to shelves outside the view ────────────────────────────────── */

const HOLD_HINT_MS = 250;

/** Where the line from the centre of a w×h stage at `angle` leaves it, `margin` px inside the edge. */
export function edgePoint(angle: number, w: number, h: number, margin = 30) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const tx = c === 0 ? Infinity : (w / 2 - margin) / Math.abs(c);
  const ty = s === 0 ? Infinity : (h / 2 - margin) / Math.abs(s);
  const t = Math.min(tx, ty);
  return { x: w / 2 + c * t, y: h / 2 + s * t };
}

export function EdgeArrows({
  arrows,
  size,
  onGlance,
  codeOf,
}: {
  arrows: { ref: SlotRef; angle: number }[];
  size: { width: number; height: number };
  /** `null` ends the glance. */
  onGlance: (ref: SlotRef | null) => void;
  codeOf: (ref: SlotRef) => string;
}) {
  const [hint, setHint] = useState(false);
  const down = useRef<{ at: number; ref: SlotRef } | null>(null);
  useEffect(() => {
    if (!hint) return;
    const t = setTimeout(() => setHint(false), 2200);
    return () => clearTimeout(t);
  }, [hint]);

  // One arrow per direction is enough: shelves of one product usually sit together.
  const shown: typeof arrows = [];
  for (const a of arrows) if (!shown.some((s) => Math.abs(Math.atan2(Math.sin(s.angle - a.angle), Math.cos(s.angle - a.angle))) < 0.35)) shown.push(a);

  const start = (ref: SlotRef) => {
    down.current = { at: performance.now(), ref };
    onGlance(ref);
  };
  const end = () => {
    const d = down.current;
    down.current = null;
    if (!d) return;
    onGlance(null);
    if (performance.now() - d.at < HOLD_HINT_MS) setHint(true);
  };

  return (
    <>
      {shown.map((a) => {
        const p = edgePoint(a.angle, size.width, size.height);
        return (
          <button
            key={`${a.ref.rackId}/${a.ref.level}/${a.ref.bay}`}
            type="button"
            aria-label={`החזק כדי להציץ במדף ${codeOf(a.ref)}`}
            title="החזק כדי להציץ"
            style={{ left: p.x, top: p.y, transform: 'translate(-50%,-50%)' }}
            className="pointer-events-auto absolute z-20 grid size-11 touch-none place-items-center rounded-full bg-signal text-on-accent shadow-float outline-offset-2 active:scale-110"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture?.(e.pointerId);
              start(a.ref);
            }}
            onPointerUp={end}
            onPointerCancel={end}
            onKeyDown={(e) => {
              if (e.key !== ' ' || e.repeat) return;
              e.preventDefault();
              start(a.ref);
            }}
            onKeyUp={(e) => {
              if (e.key === ' ') end();
            }}
            onBlur={end}
          >
            <ArrowUp className="size-5" style={{ transform: `rotate(${a.angle + Math.PI / 2}rad)` }} aria-hidden />
          </button>
        );
      })}
      {hint && (
        <p role="status" className="wh-float pointer-events-none absolute start-1/2 top-16 z-30 -translate-x-1/2 px-3 py-1.5 text-[13px] font-medium rtl:translate-x-1/2">
          החזק כדי להציץ
        </p>
      )}
    </>
  );
}

/* ── a tapped pallet, as a card over the 3D (desktop; phones use the sheet) ── */

export function PalletCard({
  line,
  units,
  summaries,
  editable,
  at,
  stage,
  onQty,
  onRemove,
  onMove,
  onClose,
}: {
  line: Line;
  units: Units;
  summaries: TruckSummary[];
  editable: boolean;
  at: { x: number; y: number };
  stage: { width: number; height: number };
  onQty: (key: string, qty: string) => void;
  onRemove: (key: string) => void;
  onMove: (key: string, vehicleId: string) => void;
  onClose: () => void;
}) {
  const W = 300;
  const left = Math.max(8, Math.min(at.x - W / 2, stage.width - W - 8));
  const top = Math.max(8, Math.min(at.y + 12, stage.height - 260));
  return (
    <div role="group" aria-label="פרטי משטח" style={{ left, top, width: W }} className={cx('anim-pop wh-float pointer-events-auto absolute z-30 p-3')} onPointerDown={(e) => e.stopPropagation()}>
      <button type="button" aria-label="סגור" onClick={onClose} className="absolute end-2 top-2 grid size-8 place-items-center rounded-s text-ink-2 hover:bg-mist">
        <X className="size-4" aria-hidden />
      </button>
      <PalletDetails line={line} item={units.get(line.item_id ?? '')} units={units} editable={editable} trucks={summaries} onQty={onQty} onRemove={onRemove} onMove={onMove} onDone={onClose} />
    </div>
  );
}
