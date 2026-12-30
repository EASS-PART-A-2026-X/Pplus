import * as DM from '@radix-ui/react-dropdown-menu';
import { Pencil, Plus, RotateCw, Trash2, TriangleAlert } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { Item as ApiItem } from '@/api/client';
import { BidiText } from '@/components/bidi';
import { ItemPicker } from '@/components/item-picker';
import { Button, Chip } from '@/components/ui';
import { Qty } from '@/features/explain';
import { MAX_BAYS, fillOf, maxLevels, slotCode, slotKey, slotsOfItem, type Item, type Layout, type Rack, type RackKind, type SlotRef, type StockMap } from '@/features/warehouse/model';
import { LookEditor } from '@/features/warehouse/look-editor';
import { useLooks } from '@/features/warehouse/looks';
import { CellPicker } from '@/features/warehouse/cell-picker';
import { cx } from '@/lib/cx';
import { fmtCells, fmtNum, fmtQty } from '@/lib/format';
import { Bar, Card, PanelHead, Stepper, emptyCellText } from '@/features/warehouse/page/common';

export function AddRackMenu({ layout, onAdd }: { layout: Layout | null; onAdd: (zoneId: string, kind: RackKind) => void }) {
  const row =
    'flex h-10 cursor-pointer items-center gap-2 rounded-s px-3 text-[14px] text-ink outline-none data-[highlighted]:bg-mist';
  return (
    <DM.Root dir="rtl">
      <DM.Trigger asChild>
        <Button icon={<Plus className="size-4" />}>הוסף מדף</Button>
      </DM.Trigger>
      <DM.Portal>
        <DM.Content align="end" sideOffset={6} className="anim-pop z-50 min-w-60 rounded-m border border-line bg-paper p-1 shadow-float">
          {(
            [
              ['rack', 'מדף משטחים באזור'],
              ['floor', 'אחסון רצפה באזור'],
            ] as const
          ).map(([kind, title]) => (
            <DM.Group key={kind}>
              <DM.Label className="px-3 pt-2 pb-1 text-[13px] font-medium text-ink-2">{title}</DM.Label>
              {layout?.zones.map((z) => (
                <DM.Item key={z.id} className={row} onSelect={() => onAdd(z.id, kind)}>
                  <span className="size-2.5 rounded-[2px]" style={{ background: z.color }} aria-hidden />
                  {z.name}
                </DM.Item>
              ))}
            </DM.Group>
          ))}
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}

/* ── Side panel ────────────────────────────────────────────────────────── */

export function SlotPanel({
  layout,
  stock,
  slot,
  item,
  apiItem,
  highlightId,
  editing,
  canEdit,
  onClose,
  onSelectSlot,
  onHighlight,
  onStartEdit,
  onAssign,
  onFill,
  picked,
  setPicked,
}: {
  layout: Layout;
  stock: StockMap;
  slot: SlotRef;
  item: Item | undefined;
  apiItem: ApiItem | undefined;
  highlightId: string | null;
  editing: boolean;
  /** False on a phone: look and pick only (WH-6). */
  canEdit: boolean;
  onClose: () => void;
  onSelectSlot: (ref: SlotRef) => void;
  onHighlight: (id: string | null) => void;
  onStartEdit: () => void;
  onAssign: (itemId: string | null) => void;
  onFill: (refs: SlotRef[], itemId: string | null) => boolean;
  picked: Set<string>;
  setPicked: (next: Set<string> | ((p: Set<string>) => Set<string>)) => void;
}) {
  const { looks, setLook } = useLooks();
  const rack = layout.racks.find((r) => r.id === slot.rackId);
  if (!rack) return null;
  const zone = layout.zones.find((z) => z.id === rack.zoneId);
  const st = stock[slotKey(slot)];
  const others = item ? slotsOfItem(layout, item.id).filter((s) => slotKey(s) !== slotKey(slot)) : [];
  const rackOf = (s: SlotRef) => layout.racks.find((r) => r.id === s.rackId);
  return (
    <Card>
      <PanelHead
        code={slotCode(rack, slot.level, slot.bay)}
        sub={`${zone?.name ?? ''} · קומה ${slot.level} · תא ${slot.bay}`}
        onClose={onClose}
      />
      <div className="flex flex-col gap-4 px-4 py-4">
        {item ? (
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="min-w-0 text-title-s font-semibold">
                <BidiText text={item.name} />
              </h3>
              {item.low && (
                <Chip tone="signal" icon={<TriangleAlert className="size-3.5" aria-hidden />}>
                  מלאי נמוך
                </Chip>
              )}
            </div>
            <p className="ltr text-end text-[13px] text-ink-2">{item.sku}</p>
            {/* The figure in this cell leads; the ≈ marks it as an estimate, the tooltip says why. */}
            <dl className="mt-3 rounded-s bg-mist px-3 py-3">
              <dt className="text-[13px] text-ink-2">בתא הזה</dt>
              <dd
                className="tnum mt-0.5 text-[28px] leading-8 font-semibold text-ink"
                title="חלוקה משוערת: המלאי נספר לכל המחסן, לא לכל תא."
              >
                {st ? `≈ ${fmtQty(st.qty, item.unit, true)}` : <span className="text-[17px] font-medium text-ink-2">{emptyCellText(item.onHand)}</span>}
              </dd>
              <div className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 border-t border-line pt-2.5 text-[13px]">
                <div className="flex items-baseline gap-1.5">
                  <dt className="text-ink-2">במחסן</dt>
                  <dd>{apiItem && <Qty item={apiItem} figure="on_hand" />}</dd>
                </div>
                <div className="flex items-baseline gap-1.5">
                  <dt className="text-ink-2">זמין</dt>
                  <dd>{apiItem && <Qty item={apiItem} figure="available" />}</dd>
                </div>
              </div>
            </dl>
            {st && st.qty > st.capacity && (
              <p className="mt-2 text-[13px] text-signal">
                יותר ממה שנכנס בתא ({fmtNum(st.capacity)}). כדאי לשבץ למוצר תא נוסף.
              </p>
            )}
            {others.length > 0 && (
              <div className="mt-3">
                <div className="mb-1.5 text-[13px] text-ink-2">נמצא גם ב־</div>
                <div className="flex flex-wrap gap-1.5">
                  {others.slice(0, 14).map((s) => (
                    <button
                      key={slotKey(s)}
                      type="button"
                      onClick={() => onSelectSlot(s)}
                      className="ltr tnum h-8 rounded-s border border-control px-2 text-[13px] hover:bg-mist"
                    >
                      {slotCode(rackOf(s)!, s.level, s.bay)}
                    </button>
                  ))}
                  {others.length > 14 && <span className="self-center text-[13px] text-ink-2">ועוד {others.length - 14}</span>}
                </div>
              </div>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                size="s"
                onClick={() => onHighlight(highlightId === item.id ? null : item.id)}
                aria-pressed={highlightId === item.id}
              >
                {highlightId === item.id ? 'בטל סימון במפה' : 'סמן את כל התאים במפה'}
              </Button>
              <Link
                to={`/items/${item.id}`}
                className="inline-flex h-8 items-center rounded-s px-3 text-[13px] font-medium text-bag hover:bg-bag-tint"
              >
                לדף המוצר
              </Link>
            </div>
            {/* What a person does about a cell's contents: count it, or see what moved (WH-5). */}
            <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="פעולות על התכולה">
              <Link
                to={`/adjustments/new?item=${item.id}`}
                className="inline-flex h-8 items-center rounded-s border border-control px-3 text-[13px] font-medium text-ink hover:bg-mist"
              >
                התאמת מלאי
              </Link>
              <Link
                to={`/moves?item=${item.id}`}
                className="inline-flex h-8 items-center rounded-s border border-control px-3 text-[13px] font-medium text-ink hover:bg-mist"
              >
                תנועות המוצר
              </Link>
            </div>
          </div>
        ) : (
          <p className="text-[14px] text-ink-2">התא פנוי. {editing ? 'בחרו מוצר כדי לשבץ אותו כאן.' : ''}</p>
        )}

        {item && canEdit && <LookEditor item={item} look={looks[item.id]} onChange={(patch) => setLook(item.id, patch)} />}

        {!canEdit && !editing ? null : editing ? (
          <div className="flex flex-col gap-2 border-t border-line pt-4">
            <span className="text-[13px] font-medium text-ink-2">המוצר שמקומו בתא הזה</span>
            <ItemPicker value={item?.id ?? null} onChange={(it) => onAssign(it.id)} label="מוצר לתא" />
            {item && (
              <Button size="s" variant="quiet" className="self-start" onClick={() => onAssign(null)}>
                פנה את התא
              </Button>
            )}
          </div>
        ) : (
          <Button size="s" variant="quiet" className="self-start" icon={<Pencil className="size-3.5" />} onClick={onStartEdit}>
            שנה את השיבוץ
          </Button>
        )}

        <div className="border-t border-line pt-4">
          <CellPicker
            layout={layout}
            stock={stock}
            rack={rack}
            selected={slot}
            highlightId={highlightId}
            editing={editing}
            onSelect={onSelectSlot}
            onStartEdit={onStartEdit}
            onFill={onFill}
            readOnly={!canEdit}
            picked={picked}
            setPicked={setPicked}
          />
        </div>
      </div>
    </Card>
  );
}

export function RackPanel({
  layout,
  stock,
  rack,
  items,
  highlightId,
  editing,
  onClose,
  onSelectSlot,
  onHighlight,
  onResize,
  onRotate,
  onRemove,
  onFill,
  picked,
  setPicked,
  onStartEdit,
  extra,
  canEdit,
}: {
  extra?: ReactNode;
  layout: Layout;
  stock: StockMap;
  rack: Rack;
  items: Map<string, Item>;
  highlightId: string | null;
  editing: boolean;
  canEdit: boolean;
  onClose: () => void;
  onSelectSlot: (ref: SlotRef) => void;
  onHighlight: (id: string | null) => void;
  onResize: (bays: number, levels: number) => void;
  onRotate: () => void;
  onRemove: () => void;
  onFill: (refs: SlotRef[], itemId: string | null) => boolean;
  picked: Set<string>;
  setPicked: (next: Set<string> | ((p: Set<string>) => Set<string>)) => void;
  onStartEdit: () => void;
}) {
  const zone = layout.zones.find((z) => z.id === rack.zoneId);
  const f = fillOf(layout, stock, [rack]);
  const inRack = useMemo(() => {
    const count = new Map<string, number>();
    for (const [k, id] of Object.entries(layout.assign)) if (k.startsWith(`${rack.id}/`)) count.set(id, (count.get(id) ?? 0) + 1);
    return [...count].map(([id, n]) => ({ item: items.get(id), n })).filter((r) => r.item);
  }, [layout.assign, rack.id, items]);
  return (
    <Card>
      <PanelHead
        code={rack.code}
        sub={`${zone?.name ?? ''} · ${rack.kind === 'floor' ? 'אחסון רצפה' : 'מדף משטחים'}`}
        onClose={onClose}
      />
      <div className="flex flex-col gap-4 px-4 py-4">
        <div>
          <div className="mb-1.5 flex items-baseline justify-between text-[13px] text-ink-2">
            <span>תאים תפוסים</span>
            <span className="tnum">
              {fmtNum(f.occupied)} מתוך {fmtNum(f.slots)}
            </span>
          </div>
          <Bar ratio={f.ratio} />
        </div>

        <div>
          <CellPicker
            layout={layout}
            stock={stock}
            rack={rack}
            highlightId={highlightId}
            editing={editing}
            onSelect={onSelectSlot}
            onStartEdit={onStartEdit}
            onFill={onFill}
            readOnly={!canEdit}
            picked={picked}
            setPicked={setPicked}
          />
        </div>

        {editing && (
          <div className="flex flex-col gap-3 border-t border-line pt-4">
            <Stepper label="תאים לרוחב" value={rack.bays} min={1} max={MAX_BAYS} onChange={(n) => onResize(n, rack.levels)} />
            <Stepper label="קומות" value={rack.levels} min={1} max={maxLevels(rack.kind)} onChange={(n) => onResize(rack.bays, n)} />
            <div className="flex flex-wrap gap-2 pt-1">
              <Button size="s" icon={<RotateCw className="size-3.5" />} onClick={onRotate}>
                סובב ב-90°
              </Button>
              <Button size="s" variant="danger" icon={<Trash2 className="size-3.5" />} onClick={onRemove}>
                הסר מדף
              </Button>
            </div>
            {extra}
          </div>
        )}

        {inRack.length > 0 && (
          <div className="border-t border-line pt-3">
            <div className="mb-1 text-[13px] font-medium text-ink-2">מוצרים במדף</div>
            <ul className="-mx-2">
              {inRack.map(({ item, n }) => (
                <li key={item!.id}>
                  <button
                    type="button"
                    onClick={() => onHighlight(highlightId === item!.id ? null : item!.id)}
                    aria-pressed={highlightId === item!.id}
                    className={cx(
                      'flex min-h-10 w-full items-center gap-3 rounded-s px-2 text-start hover:bg-mist',
                      highlightId === item!.id && 'bg-bag-tint',
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate text-[14px]">
                      <BidiText text={item!.name} />
                    </span>
                    <span className="tnum shrink-0 text-[13px] text-ink-2">{fmtCells(n)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Card>
  );
}
