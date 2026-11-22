import {
  ArrowLeftToLine,
  ArrowUpToLine,
  Crosshair,
  MousePointerClick,
  MoveHorizontal,
  MoveVertical,
  Pentagon,
  Plus,
  Ruler,
  Trash2,
  Truck,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, IconButton } from '@/components/ui';
import { cx } from '@/lib/cx';
import { setTool } from './build/tool';
import { Section } from './inspector';
import { footprint, type EditResult, type Layout, type Zone } from './model';
import { addDock, addZone, removeDock, removeZone, resizeFloor, updateDock, updateZone } from './structure';

/*
 * Editing the building itself (edit mode), one inspector tab each: zones, loading docks, and the
 * floor. Every field commits on blur or Enter through `apply`, so undo and the plan summary see it
 * like any other edit. Fields show an icon instead of a caption; the caption stays as the field's
 * accessible name and tooltip.
 *
 * Directions match the 3D view: x runs left → right, z from the back wall to the front (docks).
 */

type Apply = (r: EditResult) => boolean;

/* ── Zones ─────────────────────────────────────────────────────────────── */

export function ZonesEditor({ layout, apply, onFocusZone }: { layout: Layout; apply: Apply; onFocusZone: (id: string) => void }) {
  return (
    <Section
      icon={Pentagon}
      title="אזורים"
      action={
        <div className="flex gap-1">
          <Button size="s" variant="quiet" icon={<Pentagon className="size-3.5" />} onClick={() => setTool({ kind: 'zone' })} title="גררו מלבן על הרצפה">
            צייר
          </Button>
          <Button size="s" icon={<Plus className="size-3.5" />} onClick={() => apply(addZone(layout))} aria-label="הוסף אזור">
            הוסף
          </Button>
        </div>
      }
    >
      <ul className="flex flex-col gap-2 p-3 pt-1">
        {layout.zones.map((z) => (
          <ZoneRow key={z.id} zone={z} layout={layout} apply={apply} onFocus={() => onFocusZone(z.id)} />
        ))}
      </ul>
    </Section>
  );
}

function ZoneRow({ zone: z, layout, apply, onFocus }: { zone: Zone; layout: Layout; apply: Apply; onFocus: () => void }) {
  const set = (patch: Parameters<typeof updateZone>[2]) => apply(updateZone(layout, z.id, patch));
  return (
    <li className="rounded-s border border-line p-2" aria-label={`אזור ${z.name}`} style={{ borderInlineStartWidth: 4, borderInlineStartColor: z.color }}>
      <div className="flex items-center gap-1.5">
        <label className="wh-swatch" title="צבע" style={{ background: z.color }}>
          <input type="color" value={z.color} onChange={(e) => set({ color: e.target.value })} aria-label={`צבע האזור ${z.name}`} />
        </label>
        <TextField label="שם האזור" value={z.name} onCommit={(name) => set({ name })} className="flex-1" />
        <IconButton label={`הצג את ${z.name} במפה`} size="s" onClick={onFocus}>
          <Crosshair className="size-4" />
        </IconButton>
        <IconButton label={`הסר את ${z.name}`} size="s" onClick={() => apply(removeZone(layout, z.id))}>
          <Trash2 className="size-4" />
        </IconButton>
      </div>
      <div className="mt-1.5 grid grid-cols-4 gap-1.5">
        <NumField icon={MoveHorizontal} label="רוחב" value={z.w} onCommit={(w) => set({ w })} />
        <NumField icon={MoveVertical} label="עומק" value={z.d} onCommit={(d) => set({ d })} />
        <NumField icon={ArrowLeftToLine} label="משמאל" value={z.x} onCommit={(x) => set({ x })} />
        <NumField icon={ArrowUpToLine} label="מהקיר האחורי" value={z.z} onCommit={(v) => set({ z: v })} />
      </div>
    </li>
  );
}

/* ── Docks ─────────────────────────────────────────────────────────────── */

export function DocksEditor({ layout, apply }: { layout: Layout; apply: Apply }) {
  return (
    <Section
      icon={Truck}
      title="רמפות"
      action={
        <div className="flex gap-1">
          <Button size="s" variant="quiet" icon={<MousePointerClick className="size-3.5" />} onClick={() => setTool({ kind: 'dock' })} title="לחצו על הקיר הקדמי במפה">
            במפה
          </Button>
          <Button size="s" icon={<Plus className="size-3.5" />} onClick={() => apply(addDock(layout))} aria-label="הוסף רמפה">
            הוסף
          </Button>
        </div>
      }
    >
      {/* The front wall, seen from above, with every dock on it. */}
      <div className="px-3 pt-1">
        <svg viewBox={`0 0 ${layout.width} 4`} className="h-9 w-full" role="img" aria-label="הרמפות לאורך הקיר הקדמי" style={{ direction: 'ltr' }}>
          <rect x={0} y={0} width={layout.width} height={2.2} rx={0.6} className="fill-mist" />
          <rect x={0} y={2.2} width={layout.width} height={0.5} className="fill-line-strong" />
          {layout.docks.map((d) => (
            <g key={d.id}>
              <rect x={d.x - 1.5} y={2.2} width={3} height={1.6} rx={0.3} fill="#B9770E" opacity={0.85} />
            </g>
          ))}
        </svg>
      </div>
      <ul className="flex flex-col gap-1.5 p-3 pt-2">
        {layout.docks.map((d) => (
          <li key={d.id} className="flex items-center gap-1.5">
            <Truck className="size-4 shrink-0 text-signal" aria-hidden />
            <TextField label="שם" value={d.label} onCommit={(label) => apply(updateDock(layout, d.id, { label }))} className="flex-1" />
            <NumField icon={ArrowLeftToLine} label="מטרים משמאל" value={d.x} onCommit={(x) => apply(updateDock(layout, d.id, { x }))} className="w-24" />
            <IconButton label={`הסר את ${d.label}`} size="s" onClick={() => apply(removeDock(layout, d.id))}>
              <Trash2 className="size-4" />
            </IconButton>
          </li>
        ))}
        {layout.docks.length === 0 && <li className="py-2 text-center text-[13px] text-ink-2">אין רמפות עדיין</li>}
      </ul>
    </Section>
  );
}

/* ── The floor ─────────────────────────────────────────────────────────── */

export function FloorEditor({ layout, apply, onFocusZone }: { layout: Layout; apply: Apply; onFocusZone: (id: string) => void }) {
  return (
    <Section icon={Ruler} title="מבנה המחסן">
      <div className="px-3 pt-1">
        <MiniPlan layout={layout} onZone={onFocusZone} />
      </div>
      <div className="grid grid-cols-2 gap-2 p-3">
        <NumField icon={MoveHorizontal} label="רוחב (מ׳)" value={layout.width} onCommit={(w) => apply(resizeFloor(layout, w, layout.depth))} unit="מ׳" />
        <NumField icon={MoveVertical} label="עומק (מ׳)" value={layout.depth} onCommit={(d) => apply(resizeFloor(layout, layout.width, d))} unit="מ׳" />
      </div>
    </Section>
  );
}

/** The floor from above, to scale: zones, racks and docks. A zone click shows it on the map. */
function MiniPlan({ layout: l, onZone }: { layout: Layout; onZone: (id: string) => void }) {
  return (
    <svg viewBox={`-1 -1 ${l.width + 2} ${l.depth + 3}`} className="w-full" role="img" aria-label={`תוכנית הרצפה, ${l.width} על ${l.depth} מטרים`} style={{ direction: 'ltr' }}>
      <rect x={0} y={0} width={l.width} height={l.depth} rx={0.4} className="fill-mist stroke-line-strong" strokeWidth={0.25} />
      {l.zones.map((z) => (
        <rect
          key={z.id}
          x={z.x}
          y={z.z}
          width={z.w}
          height={z.d}
          rx={0.3}
          fill={z.color}
          fillOpacity={0.16}
          stroke={z.color}
          strokeWidth={0.2}
          strokeDasharray="0.6 0.4"
          className="cursor-pointer"
          onClick={() => onZone(z.id)}
        >
          <title>{z.name}</title>
        </rect>
      ))}
      {l.racks.map((r) => {
        const f = footprint(r);
        return <rect key={r.id} x={f.minX} y={f.minZ} width={f.maxX - f.minX} height={f.maxZ - f.minZ} className="pointer-events-none fill-ink-2" rx={0.1} />;
      })}
      {l.docks.map((d) => (
        <rect key={d.id} x={d.x - 1.5} y={l.depth} width={3} height={1.4} fill="#B9770E" opacity={0.85} rx={0.2} />
      ))}
    </svg>
  );
}

/* ── Fields ────────────────────────────────────────────────────────────── */

const field = 'h-9 w-full rounded-s border border-control bg-paper text-[14px] outline-none focus:border-ink-2';

/** A text input that commits on blur or Enter, and snaps back when the edit is refused. */
function TextField({ label, value, onCommit, className }: { label: string; value: string; onCommit: (v: string) => boolean; className?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    if (text.trim() === value) return setText(value);
    if (!onCommit(text)) setText(value);
  };
  return (
    <input
      aria-label={label}
      title={label}
      placeholder={label}
      className={cx(field, 'min-w-0 px-2', className)}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') setText(value);
      }}
    />
  );
}

/** Metres, in 0.5 steps, with an icon for a caption. Commits on blur or Enter; a refused value snaps back. */
function NumField({
  icon: Icon,
  label,
  value,
  onCommit,
  className,
  unit,
}: {
  icon: LucideIcon;
  label: string;
  value: number;
  onCommit: (v: number) => boolean;
  className?: string;
  unit?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Number(text.replace(',', '.'));
    if (!Number.isFinite(n) || n === value) return setText(String(value));
    if (!onCommit(n)) setText(String(value));
  };
  return (
    <label className={cx('relative block min-w-0', className)} title={label}>
      <Icon className="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2 text-ink-3" aria-hidden />
      <input
        aria-label={label}
        className={cx(field, 'tnum ltr pe-7 text-end', unit ? 'ps-7' : 'ps-1.5')}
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
      {unit && <span className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-[12px] text-ink-3">{unit}</span>}
    </label>
  );
}
