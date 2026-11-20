import { Building2, Crosshair, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Button, IconButton } from '@/components/ui';
import { cx } from '@/lib/cx';
import type { EditResult, Layout, Zone } from './model';
import { addDock, addZone, removeDock, removeZone, resizeFloor, updateDock, updateZone } from './structure';

/**
 * Edit the building itself (edit mode): floor size, zones (name, colour, place, size) and the
 * loading docks along the front wall. Every field commits on blur or Enter through `apply`, so
 * undo and the plan summary see it like any other edit.
 *
 * Directions match the 3D view: x runs left → right, z from the back wall to the front (docks).
 */
export function StructureEditor({
  layout,
  apply,
  onFocusZone,
}: {
  layout: Layout;
  apply: (r: EditResult) => boolean;
  onFocusZone: (id: string) => void;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className="rounded-m border border-line bg-paper" aria-labelledby="wh-structure-title">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-4 pt-3 pb-2 text-start"
      >
        <Building2 className="size-4 text-ink-2" aria-hidden />
        <h2 id="wh-structure-title" className="flex-1 text-title-s font-semibold">
          מבנה המחסן
        </h2>
        <span className="text-[13px] text-ink-2">{open ? 'הסתר' : 'הצג'}</span>
      </button>
      {open && (
        <div className="flex flex-col gap-4 px-4 pb-4">
          <Group title="גודל">
            <div className="grid grid-cols-2 gap-3">
              <NumField label="רוחב (מ׳)" value={layout.width} onCommit={(w) => apply(resizeFloor(layout, w, layout.depth))} />
              <NumField label="עומק (מ׳)" value={layout.depth} onCommit={(d) => apply(resizeFloor(layout, layout.width, d))} />
            </div>
          </Group>

          <Group
            title="אזורים"
            action={
              <Button size="s" variant="quiet" icon={<Plus className="size-3.5" />} onClick={() => apply(addZone(layout))}>
                הוסף אזור
              </Button>
            }
          >
            <ul className="flex flex-col gap-3">
              {layout.zones.map((z) => (
                <ZoneRow key={z.id} zone={z} layout={layout} apply={apply} onFocus={() => onFocusZone(z.id)} />
              ))}
            </ul>
          </Group>

          <Group
            title="רמפות (בקיר הקדמי)"
            action={
              <Button size="s" variant="quiet" icon={<Plus className="size-3.5" />} onClick={() => apply(addDock(layout))}>
                הוסף רמפה
              </Button>
            }
          >
            <ul className="flex flex-col gap-2">
              {layout.docks.map((d) => (
                <li key={d.id} className="flex items-end gap-2">
                  <TextField label="שם" value={d.label} onCommit={(label) => apply(updateDock(layout, d.id, { label }))} className="flex-1" />
                  <NumField
                    label="מטרים משמאל"
                    value={d.x}
                    onCommit={(x) => apply(updateDock(layout, d.id, { x }))}
                    className="w-28"
                  />
                  <IconButton label={`הסר את ${d.label}`} size="s" onClick={() => apply(removeDock(layout, d.id))}>
                    <Trash2 className="size-4" />
                  </IconButton>
                </li>
              ))}
            </ul>
          </Group>
        </div>
      )}
    </section>
  );
}

function ZoneRow({ zone: z, layout, apply, onFocus }: { zone: Zone; layout: Layout; apply: (r: EditResult) => boolean; onFocus: () => void }) {
  const set = (patch: Parameters<typeof updateZone>[2]) => apply(updateZone(layout, z.id, patch));
  return (
    <li className="rounded-s border border-line p-3" aria-label={`אזור ${z.name}`}>
      <div className="flex items-end gap-2">
        <label className="flex flex-col gap-1 text-[12px] text-ink-2">
          צבע
          <input
            type="color"
            value={z.color}
            onChange={(e) => set({ color: e.target.value })}
            aria-label={`צבע האזור ${z.name}`}
            className="h-9 w-10 cursor-pointer rounded-s border border-control bg-paper p-0.5"
          />
        </label>
        <TextField label="שם האזור" value={z.name} onCommit={(name) => set({ name })} className="flex-1" />
        <IconButton label={`הצג את ${z.name} במפה`} size="s" onClick={onFocus}>
          <Crosshair className="size-4" />
        </IconButton>
        <IconButton label={`הסר את ${z.name}`} size="s" onClick={() => apply(removeZone(layout, z.id))}>
          <Trash2 className="size-4" />
        </IconButton>
      </div>
      <div className="mt-2 grid grid-cols-4 gap-2">
        <NumField label="רוחב" value={z.w} onCommit={(w) => set({ w })} />
        <NumField label="עומק" value={z.d} onCommit={(d) => set({ d })} />
        <NumField label="משמאל" value={z.x} onCommit={(x) => set({ x })} />
        <NumField label="מהקיר האחורי" value={z.z} onCommit={(v) => set({ z: v })} />
      </div>
    </li>
  );
}

function Group({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="border-t border-line pt-3 first:border-t-0 first:pt-0">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-[13px] font-medium text-ink-2">{title}</h3>
        {action}
      </div>
      {children}
    </div>
  );
}

const field = 'h-9 w-full rounded-s border border-control bg-paper px-2 text-[14px] outline-none focus:border-ink-2';

/** A text input that commits on blur or Enter, and snaps back when the edit is refused. */
function TextField({ label, value, onCommit, className }: { label: string; value: string; onCommit: (v: string) => boolean; className?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    if (text.trim() === value) return setText(value);
    if (!onCommit(text)) setText(value);
  };
  return (
    <label className={cx('flex min-w-0 flex-col gap-1 text-[12px] text-ink-2', className)}>
      {label}
      <input
        className={field}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') setText(value);
        }}
      />
    </label>
  );
}

/** Metres, in 0.5 steps. Commits on blur or Enter; a refused value snaps back. */
function NumField({ label, value, onCommit, className }: { label: string; value: number; onCommit: (v: number) => boolean; className?: string }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Number(text.replace(',', '.'));
    if (!Number.isFinite(n) || n === value) return setText(String(value));
    if (!onCommit(n)) setText(String(value));
  };
  return (
    <label className={cx('flex min-w-0 flex-col gap-1 text-[12px] text-ink-2', className)}>
      {label}
      <input
        className={cx(field, 'tnum ltr text-end')}
        inputMode="decimal"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') setText(String(value));
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const n = (Number(text) || 0) + (e.key === 'ArrowUp' ? 0.5 : -0.5);
            if (onCommit(n)) setText(String(n));
          }
        }}
      />
    </label>
  );
}
