import { ArrowRight, Minus, Plus, Send, Settings2, Split, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ApiError } from '@/api/client';
import { useAllItems, useVehicles } from '@/api/hooks';
import { ConfirmDialog } from '@/components/overlay';
import { Button } from '@/components/ui';
import { HandledError, type ShipmentDraftApi } from '@/features/documents/use-shipment-draft';
import { shortName } from '@/features/explain';
import { ProductThumb } from '@/features/product-icon';
import { cx } from '@/lib/cx';
import { fmtNum, num, unitName } from '@/lib/format';
import { FleetDrawer } from './fleet-drawer';
import { kgText, Meter, Plate, spotsOf, toSpec, TruckGlyph } from './fleet-parts';
import { PalletDetails } from './pallet-details';
import { ShelfSearch, useProductShelf } from './product-shelf';
import { splitLines, summarize, useLineUnits } from './truck-summary';
import { DragGhost, useDragToTruck } from './use-drag-to-truck';
// The panel's frosted surface (`.glass`): without it the panel is see-through over the 3D world.
import './shipping.css';

export interface LoadingPanelProps {
  draft: ShipmentDraftApi;
  /** The truck being loaded (vehicle id). */
  truckId: string;
  /** The trucks of this shipment, in dock order (vehicle ids). */
  trucks: string[];
  /** 'side' beside the truck; 'sheet' is the phone's bottom sheet. */
  mode: 'side' | 'sheet';
  /** Forklift trips on their way (the chip finishes them all). */
  queued: number;
  /** Pallets with no free spot, shown as one stack by the door. */
  overflow: number;
  selectedPallet: { vehicleId: string; itemId: string } | null;
  /** Items the shelves cannot supply another pallet of. */
  shortOnShelves: Set<string>;
  onSelectTruck: (id: string) => void;
  /** A free active truck joins the shipment (it takes the first free ramp). */
  onAddTruck: (id: string) => void;
  /** The truck leaves the shipment; its pallets go to another one. Offered only while there is another. */
  onRemoveTruck: (id: string) => void;
  /** The product under the pointer or focus (null: none), so its rack slots can pulse. */
  onHoverItem: (itemId: string | null) => void;
  onFinishTrips: () => void;
  onBack: () => void;
  /** The shipment was posted: close the curtains and drive the truck out. */
  onDispatch: () => void;
  onClearPallet: () => void;
}

const STAGE_SELECTOR = '[data-loading-stage]';

/**
 * The loading panel beside the truck (a bottom sheet on phones): the products to load, the
 * truck's meters, and the way out ("חזרה למחסן" keeps the draft; "שגר משאית" posts it).
 * A product dropped on an element marked `data-loading-stage` lands on the truck being loaded.
 */
export function LoadingPanel(props: LoadingPanelProps) {
  const { draft, truckId, trucks, mode, queued, overflow, selectedPallet, shortOnShelves, onSelectTruck, onAddTruck, onRemoveTruck, onHoverItem, onFinishTrips, onBack, onDispatch, onClearPallet } = props;
  const vehiclesQ = useVehicles();
  const vehicles = useMemo(() => (vehiclesQ.data ?? []).map(toSpec), [vehiclesQ.data]);
  const allItems = useAllItems().data;
  const units = useLineUnits(draft.lines);
  const sums = useMemo(() => summarize(vehicles, trucks, draft.lines, units), [vehicles, trucks, draft.lines, units]);
  const cur = sums.find((t) => t.vehicle.id === truckId);
  const editable = draft.doc?.status === 'draft';
  const { q, setQ, shelf } = useProductShelf(allItems);
  const itemsById = useMemo(() => new Map((allItems ?? []).map((i) => [i.id, i] as const)), [allItems]);

  const { drag, startDrag, ghostRef, suppressClick } = useDragToTruck<string>({
    enabled: editable && Boolean(cur),
    dropTarget: (x, y) => (document.elementFromPoint?.(x, y)?.closest(STAGE_SELECTOR) ? truckId : null),
    onLift: () => onHoverItem(null),
    onDrop: (over, itemId) => draft.add(itemId, over),
  });

  const [fleetOpen, setFleetOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [posting, setPosting] = useState(false);

  const overTrucks = sums.filter((t) => t.overKg || t.overSpots);
  const moves = draft.lines.filter((l) => l.item_id && num(l.qty) > 0).length;
  // An approved shipment takes no more edits, but it is still posted from here.
  const postable = draft.doc?.status === 'draft' || draft.doc?.status === 'approved';
  const canDispatch = postable && moves > 0 && overTrucks.length === 0;
  const free = vehicles.filter((v) => v.active && !trucks.includes(v.id));
  const [menu, setMenu] = useState(false);

  const approve = async () => {
    setPosting(true);
    try {
      await draft.approve();
    } catch (e) {
      if (!(e instanceof HandledError)) toast.error(e instanceof ApiError ? e.message : 'האישור נכשל. נסה שוב.');
    } finally {
      setPosting(false);
    }
  };

  const dispatch = async () => {
    setPosting(true);
    try {
      await draft.post();
      setConfirm(false);
      onDispatch();
    } catch (e) {
      setConfirm(false);
      if (!(e instanceof HandledError)) toast.error(e instanceof ApiError ? e.message : 'הרישום נכשל. נסה שוב.');
    } finally {
      setPosting(false);
    }
  };

  const palletLine = selectedPallet ? draft.lines.find((l) => l.item_id === selectedPallet.itemId && l.vehicle_id === selectedPallet.vehicleId && num(l.qty) > 0) : undefined;
  const showDetails = mode === 'sheet' && Boolean(palletLine);

  return (
    <aside
      aria-label="העמסה"
      className={cx('glass flex min-h-0 flex-col overflow-hidden shadow-float', mode === 'side' ? 'h-full w-[360px] max-w-full rounded-l' : 'max-h-[min(72vh,560px)] w-full rounded-t-l')}
    >
      {showDetails && palletLine ? (
        <div className="p-3">
          <button type="button" onClick={onClearPallet} className="mb-3 inline-flex h-9 items-center gap-1.5 rounded-s px-2 text-[13.5px] font-medium text-bag hover:bg-bag-tint pointer-coarse:h-11">
            <ArrowRight className="size-4" aria-hidden />
            חזרה למוצרים
          </button>
          <div role="group" aria-label="פרטי משטח">
            <PalletDetails
              line={palletLine}
              item={units.get(palletLine.item_id ?? '') ?? itemsById.get(palletLine.item_id ?? '')}
              units={units}
              editable={editable}
              trucks={sums}
              onQty={draft.setQty}
              onRemove={draft.remove}
              onMove={draft.move}
              onDone={onClearPallet}
            />
          </div>
        </div>
      ) : (
        <>
          {/* the trucks of this shipment, the fleet, the queue */}
          <div className="flex items-center gap-1.5 p-2">
            <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none]" role="tablist" aria-label="משאיות במשלוח">
              {sums.map((t) => (
                <button
                  key={t.vehicle.id}
                  type="button"
                  role="tab"
                  aria-selected={t.vehicle.id === truckId}
                  onClick={() => onSelectTruck(t.vehicle.id)}
                  className={cx(
                    'flex h-9 shrink-0 items-center gap-1.5 rounded-s border px-2 text-[12.5px] font-semibold whitespace-nowrap pointer-coarse:h-11',
                    t.vehicle.id === truckId ? 'border-line bg-paper shadow-sm' : 'border-transparent text-ink-2 hover:bg-paper/60',
                  )}
                >
                  <TruckGlyph kind={t.vehicle.kind} width={24} className={t.vehicle.id === truckId ? 'text-bag' : undefined} />
                  {t.vehicle.name}
                </button>
              ))}
            </div>
            {editable && (
              <button
                type="button"
                aria-expanded={menu}
                onClick={() => setMenu((m) => !m)}
                className="inline-flex h-9 shrink-0 items-center gap-1 rounded-s px-2 text-[12.5px] font-medium text-bag hover:bg-bag-tint pointer-coarse:h-11"
              >
                <Plus className="size-4" aria-hidden />
                הוסף משאית
              </button>
            )}
            <button type="button" onClick={() => setFleetOpen(true)} className="inline-flex h-9 shrink-0 items-center gap-1 rounded-s px-2 text-[12.5px] font-medium text-bag hover:bg-bag-tint pointer-coarse:h-11">
              <Settings2 className="size-4" aria-hidden />
              צי המשאיות
            </button>
          </div>

          {menu && editable && (
            <div className="mx-2 mb-2 rounded-m border border-line bg-paper p-1" role="menu" aria-label="משאיות פנויות בצי">
              {free.length ? (
                free.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenu(false);
                      onAddTruck(v.id);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-s p-2 text-start hover:bg-mist pointer-coarse:min-h-11"
                  >
                    <TruckGlyph kind={v.kind} width={28} className="text-ink-2" />
                    <span className="min-w-0 flex-1">
                      <b className="block truncate text-[13px] font-semibold">{v.name}</b>
                      <span className="tnum block text-[12px] text-ink-3">
                        עד {kgText(v.payloadKg)}, {fmtNum(spotsOf(v))} משטחים
                      </span>
                    </span>
                    <Plate plate={v.plate} />
                  </button>
                ))
              ) : (
                <p className="px-2 py-1.5 text-[13px] text-ink-3">כל המשאיות הפעילות כבר במשלוח.</p>
              )}
            </div>
          )}

          {cur && (
            <div className="px-3 pb-2">
              <div className="mb-2 flex items-center gap-2">
                <Plate plate={cur.vehicle.plate} />
                <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{cur.vehicle.name}</span>
                {editable && sums.length > 1 && (
                  <button
                    type="button"
                    aria-label={`הסר את ${cur.vehicle.name} מהמשלוח`}
                    onClick={() => onRemoveTruck(cur.vehicle.id)}
                    className="grid size-8 shrink-0 place-items-center rounded-s text-ink-3 hover:bg-mist hover:text-ink pointer-coarse:size-11"
                  >
                    <Minus className="size-4" aria-hidden />
                  </button>
                )}
                {queued > 0 && (
                  <button type="button" onClick={onFinishTrips} className="tnum inline-flex h-7 items-center rounded-full bg-bag-tint px-2.5 text-[12px] font-semibold text-bag hover:bg-bag hover:text-on-accent pointer-coarse:h-9" title="סיים את כל ההובלות עכשיו">
                    {fmtNum(queued)} בדרך
                  </button>
                )}
                {overflow > 0 && <span className="tnum inline-flex h-7 items-center rounded-full bg-danger-tint px-2.5 text-[12px] font-semibold text-danger">+{fmtNum(overflow)} חורגים</span>}
              </div>
              <div className="grid grid-cols-2 gap-3 text-[12px] text-ink-3">
                <div>
                  <div className="mb-1 flex justify-between">
                    <span>משקל</span>
                    <b className={cx('tnum font-semibold', cur.overKg ? 'text-danger' : 'text-ink')}>{kgText(cur.weightKg)}</b>
                  </div>
                  <Meter used={cur.weightKg} limit={cur.vehicle.payloadKg} label="משקל" />
                  <div className="tnum mt-1">מותר {kgText(cur.vehicle.payloadKg)}</div>
                </div>
                <div>
                  <div className="mb-1 flex justify-between">
                    <span>משטחים</span>
                    <b className={cx('tnum font-semibold', cur.overSpots ? 'text-danger' : 'text-ink')}>
                      {fmtNum(cur.pallets)}/{fmtNum(cur.spots)}
                    </b>
                  </div>
                  <Meter used={cur.pallets} limit={cur.spots} label="משטחים" />
                  <div className="tnum mt-1">{cur.unknownWeight.length ? `${cur.unknownWeight.length} מוצרים בלי משקל` : 'לפי משקל נטו'}</div>
                </div>
              </div>
            </div>
          )}

          {overTrucks.length > 0 && (
            <div className="grid gap-2 px-3 pb-2">
              {overTrucks.map((t) => (
                <p key={t.vehicle.id} role="alert" className="flex flex-wrap items-center gap-2 rounded-m bg-danger-tint px-3 py-2 text-[13px] text-danger">
                  <TriangleAlert className="size-4 shrink-0" aria-hidden />
                  <b className="font-semibold">{t.vehicle.name}:</b>
                  {t.overKg && `עומס יתר של ${kgText(t.weightKg - t.vehicle.payloadKg)}.`} {t.overSpots && `${fmtNum(t.pallets - t.spots)} משטחים לא נכנסים.`}
                  {editable && sums.length > 1 && (
                    <button
                      type="button"
                      className="ms-auto inline-flex h-8 items-center gap-1.5 rounded-s border border-danger px-2.5 font-medium hover:bg-paper pointer-coarse:h-11"
                      onClick={() => draft.replace(splitLines(draft.lines, sums, units))}
                    >
                      <Split className="size-4" aria-hidden /> חלק אוטומטית בין המשאיות
                    </button>
                  )}
                </p>
              ))}
            </div>
          )}

          {/* products to load */}
          {editable && cur && (
            <div className="flex min-h-0 flex-1 flex-col border-t border-line">
              <div className="p-2">
                <ShelfSearch value={q} onChange={setQ} className="w-full" />
              </div>
              <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 [touch-action:pan-y]" aria-label="מוצרים">
                {shelf.map((it) => {
                  const onTruck = cur.lines.filter((l) => l.item_id === it.id).reduce((s, l) => s + num(l.qty), 0);
                  return (
                    <li
                      key={it.id}
                      onPointerDown={(e) => startDrag(it.id, e)}
                      onPointerEnter={() => onHoverItem(it.id)}
                      onPointerLeave={() => onHoverItem(null)}
                      onFocus={() => onHoverItem(it.id)}
                      onBlur={() => onHoverItem(null)}
                      className={cx('mb-1.5 cursor-grab rounded-m border p-2 active:cursor-grabbing', onTruck ? 'border-bag' : 'border-line', drag?.itemId === it.id && 'scale-95 opacity-40')}
                    >
                      <div className="flex items-center gap-2.5">
                        <ProductThumb spec={it.spec as never} name={it.name_he} size={34} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-semibold">{shortName(it.name_he)}</span>
                          <span className="tnum block truncate text-[12px] text-ink-3">
                            {fmtNum(it.stat?.available_display ?? 0)} {unitName(it.display_uom_code, num(it.stat?.available_display), true)} במלאי
                          </span>
                        </span>
                        {onTruck > 0 && <span className="tnum grid h-6 min-w-6 place-items-center rounded-full bg-bag px-1.5 text-[12px] font-semibold text-on-accent">{fmtNum(onTruck)}</span>}
                        <button
                          type="button"
                          aria-label={`העמס ${it.name_he} על ${cur.vehicle.name}`}
                          onClick={() => {
                            if (!suppressClick.current) draft.add(it.id, cur.vehicle.id);
                          }}
                          className="grid size-10 shrink-0 place-items-center rounded-s border border-line text-bag hover:border-bag hover:bg-bag-tint pointer-coarse:size-11"
                        >
                          <Plus className="size-4" aria-hidden />
                        </button>
                      </div>
                      {shortOnShelves.has(it.id) && <div className="mt-1.5 text-[12px] text-signal">אין מספיק על המדפים</div>}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {!editable && <p className="px-3 pb-3 text-[13px] text-ink-2">המשלוח הזה כבר לא ניתן לעריכה.</p>}
        </>
      )}

      <div className="mt-auto flex items-center gap-2 border-t border-line p-2">
        <Button variant="quiet" onClick={onBack} icon={<ArrowRight className="size-4" aria-hidden />}>
          חזרה למחסן
        </Button>
        {draft.needsApproval ? (
          <Button variant="primary" className="ms-auto" disabled={!canDispatch} loading={posting} onClick={() => void approve()} icon={<Send className="size-4" aria-hidden />}>
            אשר לרישום
          </Button>
        ) : (
          <Button variant="primary" className="ms-auto" disabled={!canDispatch} loading={posting} onClick={() => setConfirm(true)} icon={<Send className="size-4" aria-hidden />}>
            שגר משאית
          </Button>
        )}
      </div>

      {drag && <DragGhost ghostRef={ghostRef} item={itemsById.get(drag.itemId)} target={drag.over ? `← ${cur?.vehicle.name ?? ''}` : ''} />}

      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="שגר משאית?"
        body={
          <>
            <p>{`ירשום ${moves === 1 ? 'תנועת יציאה אחת' : `${moves} תנועות יציאה`} מהמחסן ויוריד מהמלאי.`}</p>
            <p>לא ניתן לערוך לאחר מכן, רק לתקן בתנועה הפוכה.</p>
          </>
        }
        confirm="שגר משאית"
        onConfirm={() => void dispatch()}
        loading={posting}
      />
      <FleetDrawer open={fleetOpen} onOpenChange={setFleetOpen} />
    </aside>
  );
}
