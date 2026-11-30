import * as Popover from '@radix-ui/react-popover';
import { Plus, Truck, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DocSummary } from '@/api/client';
import { useCustomers } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { Button, Field, Select, Skeleton } from '@/components/ui';
import { toSpec } from '@/features/shipping/fleet-parts';
import type { DockRow } from '@/features/shipping/use-docks';
import { cx } from '@/lib/cx';
import { fmtDay, fmtNum, linesText } from '@/lib/format';

/*
 * The shipments side of the warehouse map: a "משלוחים" button with the list of open shipments
 * (picking one is the same as tapping its ramp), and the small form that opens on an empty ramp
 * ("משלוח חדש ברמפה D2"): the customer and the truck. Nothing here saves; the owner does.
 */

type Vehicle = ReturnType<typeof toSpec>;

/** A ramp's label without the word "רמפה", so "רמפה {label}" reads right for "D2" and for "רמפה 1" alike. */
export const rampLabel = (label: string) => label.replace(/^רמפה\s*/, '');

export interface ShipmentFill {
  pallets: number;
  spots: number;
}

export interface ShipmentsListProps {
  /** Open (unposted) shipments, any order; today's come first. */
  open: DocSummary[];
  /** Which truck holds which ramp in the warehouse on screen. */
  rows: DockRow[];
  vehicles: Vehicle[];
  /** Pallets / spots of a shipment's trucks, when its lines are known. */
  fillOf: (documentId: string) => ShipmentFill | null;
  loading?: boolean;
  /** Just the icon (the phone's round buttons). */
  iconOnly?: boolean;
  onPick: (documentId: string) => void;
}

const isToday = (iso: string) => new Date(iso).toDateString() === new Date().toDateString();

export function ShipmentsList({ open, rows, vehicles, fillOf, loading, iconOnly, onPick }: ShipmentsListProps) {
  const [shown, setShown] = useState(false);
  const customers = useCustomers().data;
  const name = useMemo(() => new Map((customers ?? []).map((c) => [c.id, c.name] as const)), [customers]);
  const vehicleName = useMemo(() => new Map(vehicles.map((v) => [v.id, v.name] as const)), [vehicles]);
  const sorted = useMemo(
    () => [...open].sort((a, b) => Number(isToday(b.occurred_at)) - Number(isToday(a.occurred_at)) || b.occurred_at.localeCompare(a.occurred_at)),
    [open],
  );

  return (
    <Popover.Root open={shown} onOpenChange={setShown}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={iconOnly ? 'משלוחים' : undefined}
          // Beside the page's other buttons it is one of them (same height, border and hover); on a phone, a round map button.
          className={cx(
            'inline-flex items-center gap-2 font-medium text-ink',
            iconOnly
              ? 'wh-float h-11 w-11 justify-center'
              : 'h-10 rounded-s border border-control bg-paper px-3 text-[14px] transition-colors duration-150 hover:bg-mist pointer-coarse:h-11',
          )}
          aria-haspopup="dialog"
        >
          <Truck className={cx('shrink-0 text-ink-2', iconOnly ? 'size-5' : 'size-4')} aria-hidden />
          {!iconOnly && 'משלוחים'}
          {!iconOnly && open.length > 0 && <span className="tnum grid h-5 min-w-5 place-items-center rounded-full bg-bag px-1.5 text-[11.5px] font-semibold text-on-accent">{fmtNum(open.length)}</span>}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          dir="rtl"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          aria-label="משלוחים פתוחים"
          className="anim-pop z-50 flex max-h-[min(70dvh,520px)] w-[min(380px,calc(100vw-24px))] flex-col overflow-hidden rounded-m border border-line bg-paper shadow-float"
        >
          <h2 className="px-4 pt-3 pb-1 text-title-s font-semibold">משלוחים פתוחים</h2>
          {loading ? (
            <div className="px-4 pb-3">
              <Skeleton className="h-12" />
            </div>
          ) : sorted.length === 0 ? (
            <p className="px-4 pt-2 pb-4 text-[13.5px] text-ink-2">אין משלוחים פתוחים. לחצו על רמפה ריקה במפה כדי לפתוח משלוח חדש.</p>
          ) : (
            <ul className="min-h-0 flex-1 overflow-y-auto">
              {sorted.map((d) => {
                const mine = rows.filter((r) => r.document_id === d.id);
                const fill = fillOf(d.id);
                const who = (d.partner_id && name.get(d.partner_id)) || d.display_number || 'משלוח';
                return (
                  <li key={d.id} className="border-t border-line first:border-t-0">
                    <button
                      type="button"
                      onClick={() => {
                        setShown(false);
                        onPick(d.id);
                      }}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-start hover:bg-mist pointer-coarse:py-3.5"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-medium">
                          <BidiText text={who} />
                        </span>
                        <span className="tnum block truncate text-[12.5px] text-ink-2">
                          {[isToday(d.occurred_at) ? 'היום' : fmtDay(d.occurred_at), linesText(d.line_count), d.status === 'approved' ? 'מאושר' : null].filter(Boolean).join(' · ')}
                        </span>
                        <span className="block truncate text-[12.5px] text-ink-3">
                          {mine.length ? mine.map((r) => vehicleName.get(r.vehicle_id) ?? 'משאית').join(', ') : 'אין עדיין משאית'}
                        </span>
                      </span>
                      {fill && fill.spots > 0 && (
                        <span className={cx('tnum shrink-0 rounded-full px-2 py-0.5 text-[12px] font-semibold', fill.pallets > fill.spots ? 'bg-danger-tint text-danger' : 'bg-bag-tint text-bag')}>
                          {fmtNum(fill.pallets)}/{fmtNum(fill.spots)}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/* ── an empty ramp: a new shipment ─────────────────────────────────────── */

export interface NewShipmentPopoverProps {
  dockLabel: string;
  /** Where the tap landed, relative to the stage. */
  at: { x: number; y: number };
  /** The stage's size, to keep the card inside it. */
  stage: { width: number; height: number };
  /** Pixels of each side of the stage under floating panels; the card keeps clear of them when it fits. */
  avoid?: { left: number; right: number; top: number; bottom: number };
  vehicles: Vehicle[];
  /** Vehicles already on an open shipment, so the default is a free truck. */
  busyVehicles: ReadonlySet<string>;
  busy?: boolean;
  /** Shown under the form when the last attempt failed. */
  error?: string | null;
  onConfirm: (v: { customerId: string; vehicleId: string }) => void;
  onClose: () => void;
}

const W = 300;

/** Clamps `want` into [lo, hi], or into [loAll, hiAll] when the narrower range has no room. */
function clampInto(want: number, lo: number, hi: number, loAll: number, hiAll: number) {
  if (hi >= lo) return Math.max(lo, Math.min(want, hi));
  return Math.max(loAll, Math.min(want, hiAll));
}

const NO_AVOID = { left: 0, right: 0, top: 0, bottom: 0 };
const H = 300;

export function NewShipmentPopover({ dockLabel, at, stage, avoid = NO_AVOID, vehicles, busyVehicles, busy, error, onConfirm, onClose }: NewShipmentPopoverProps) {
  const customers = useCustomers().data;
  const active = useMemo(() => vehicles.filter((v) => v.active), [vehicles]);
  const [customerId, setCustomerId] = useState('');
  const [vehicleId, setVehicleId] = useState('');
  const [missing, setMissing] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLSelectElement>(null);

  // The default truck: the first active one that is not already on an open shipment.
  const dflt = (active.find((v) => !busyVehicles.has(v.id)) ?? active[0])?.id ?? '';
  const truck = vehicleId || dflt;

  useEffect(() => first.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  // The stage sits in its own stacking layer, so the floating panels always draw over this card:
  // it keeps to the part of the stage they leave uncovered whenever it fits there.
  const left = clampInto(at.x - W / 2, avoid.left + 8, stage.width - avoid.right - W - 8, 8, stage.width - W - 8);
  // Below the tap when it fits above the bottom chrome; otherwise above it, so the ramp stays in sight
  // (on a phone the ramps sit at the bottom, right over the sheet).
  const below = at.y + 14;
  const want = below + H <= stage.height - avoid.bottom ? below : at.y - 14 - H;
  const top = clampInto(want, avoid.top + 8, stage.height - avoid.bottom - H, 8, stage.height - H);

  const submit = () => {
    if (!customerId) {
      setMissing(true);
      return;
    }
    if (!truck) return;
    onConfirm({ customerId, vehicleId: truck });
  };

  return (
    <div
      ref={cardRef}
      role="dialog"
      aria-label={`משלוח חדש ברמפה ${rampLabel(dockLabel)}`}
      style={{ left, top, width: W }}
      className="anim-pop wh-float absolute z-30 flex flex-col gap-3 p-3.5"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold">משלוח חדש ברמפה {rampLabel(dockLabel)}</h2>
        <button type="button" aria-label="סגור" onClick={onClose} className="grid size-8 place-items-center rounded-s text-ink-2 hover:bg-mist pointer-coarse:size-11">
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <Field label="לקוח" htmlFor="ns-customer" required error={missing && !customerId ? 'בחרו לקוח' : null}>
        <Select
          id="ns-customer"
          ref={first}
          value={customerId}
          invalid={missing && !customerId}
          onChange={(e) => {
            setCustomerId(e.target.value);
            setMissing(false);
          }}
        >
          <option value="">בחר לקוח</option>
          {(customers ?? [])
            .filter((c) => c.is_active)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
        </Select>
      </Field>
      <Field label="משאית" htmlFor="ns-truck" error={active.length === 0 ? 'אין משאית פעילה בצי. הוסיפו משאית בהגדרות הצי.' : null}>
        <Select id="ns-truck" value={truck} onChange={(e) => setVehicleId(e.target.value)} disabled={active.length === 0}>
          {active.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
              {busyVehicles.has(v.id) ? ' (במשלוח אחר)' : ''}
            </option>
          ))}
        </Select>
      </Field>
      {error && (
        <p role="alert" className="rounded-s bg-danger-tint px-3 py-2 text-[13px] text-danger">
          {error}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        <Button variant="quiet" onClick={onClose}>
          ביטול
        </Button>
        <Button variant="primary" loading={busy} disabled={!truck} onClick={submit} icon={<Plus className="size-4" aria-hidden />}>
          פתח משלוח
        </Button>
      </div>
    </div>
  );
}
