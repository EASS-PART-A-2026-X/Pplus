import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Copy, Rows3 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Button, Input, Kbd, useFieldId } from '@/components/ui';
import { cx } from '@/lib/cx';
import { SNAP, findRack, rackSize, type Layout, type Rack, type RackId } from '../model';
import { AISLE_MIN, arrayRack, copyRacks, type IdResult } from '../tools';
import type { LabCtx, LabOutput } from './registry';

/*
 * Lab "copy": blueprints, the way factory games copy a machine. In edit mode, with a rack selected,
 * Ctrl+C / Ctrl+V / Ctrl+D copy it into the nearest free spot, and the rack panel gets a "row of
 * racks" form that repeats the rack N times at a fixed spacing (centre to centre).
 */

const newId = (): RackId => `r-${crypto.randomUUID().slice(0, 8)}`;

/** Rounds up to the grid, so a default never lands a hair short of the aisle it promises. */
const ceilSnap = (v: number) => Math.ceil(v / SNAP - 1e-9) * SNAP;

type Dir = 'back' | 'front' | 'right' | 'left';

/**
 * Directions follow the arrow keys (which nudge a rack the same way): the camera looks from +z, so
 * "back" (up the screen) is −z, "front" (towards the viewer) is +z, and screen-right is +x.
 */
const DIRS: { id: Dir; label: string; axis: 'x' | 'z'; sign: 1 | -1; icon: ReactNode }[] = [
  { id: 'back', label: 'אחורה', axis: 'z', sign: -1, icon: <ArrowUp className="size-4" aria-hidden /> },
  { id: 'front', label: 'קדימה', axis: 'z', sign: 1, icon: <ArrowDown className="size-4" aria-hidden /> },
  { id: 'right', label: 'ימינה', axis: 'x', sign: 1, icon: <ArrowRight className="size-4" aria-hidden /> },
  { id: 'left', label: 'שמאלה', axis: 'x', sign: -1, icon: <ArrowLeft className="size-4" aria-hidden /> },
];

/** How much of the floor the rack takes along an axis. */
const sizeAlong = (r: Rack, axis: 'x' | 'z') => (axis === 'x' ? rackSize(r).w : rackSize(r).d);

/**
 * The spacing that makes sense by default: across the rack's face, its depth plus a forklift aisle
 * (the next row); along its length, its length plus a metre (a walkway between neighbours).
 */
function defaultSpacing(r: Rack, axis: 'x' | 'z') {
  const acrossFace = (r.rot === 0) === (axis === 'z');
  return ceilSnap(sizeAlong(r, axis) + (acrossFace ? AISLE_MIN : 1));
}

const fmtM = (v: number) => (Math.round(v * 100) / 100).toLocaleString('he-IL', { maximumFractionDigits: 2 });

/** Applies a copy and selects the rack it made last; toasts the new code. */
function applyCopy(ctx: LabCtx, r: IdResult, verb: string) {
  if (!ctx.apply(r) || !r.ok || !r.ids?.length) return false;
  const last = r.ids[r.ids.length - 1]!;
  ctx.setSelection({ kind: 'rack', id: last });
  const codes = r.ids.map((id) => findRack(r.layout, id)?.code).filter(Boolean);
  toast.success(codes.length === 1 ? `${verb}: ${codes[0]}` : `${verb}: ${codes[0]} עד ${codes[codes.length - 1]}`);
  return true;
}

export function useCopy(ctx: LabCtx, on: boolean): LabOutput {
  // The clipboard holds a rack id: pasting copies that rack as it is at paste time.
  const clip = useRef<RackId | null>(null);
  useEffect(() => {
    if (!on || !ctx.editing) clip.current = null;
  }, [on, ctx.editing]);

  if (!on) return {};

  const duplicate = (id: RackId) => ctx.layout && applyCopy(ctx, copyRacks(ctx.layout, [id], newId), 'נוצר מדף');

  return {
    onKey: (e) => {
      const { layout, selection } = ctx;
      if (!ctx.editing || !layout) return false;
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return false;
      // By physical key, so a Hebrew keyboard layout works too.
      const k = e.code === 'KeyC' ? 'c' : e.code === 'KeyV' ? 'v' : e.code === 'KeyD' ? 'd' : e.key.toLowerCase();
      const selected = selection?.kind === 'rack' && findRack(layout, selection.id) ? selection.id : null;
      if (k === 'c' && selected) {
        e.preventDefault();
        clip.current = selected;
        toast.success('המדף הועתק');
        return true;
      }
      if (k === 'v' && clip.current) {
        e.preventDefault();
        if (!findRack(layout, clip.current)) {
          clip.current = null;
          toast.error('המדף שהועתק כבר לא קיים');
          return true;
        }
        applyCopy(ctx, copyRacks(layout, [clip.current], newId), 'המדף הודבק');
        return true;
      }
      if (k === 'd' && selected) {
        e.preventDefault(); // the browser's "bookmark this page"
        duplicate(selected);
        return true;
      }
      return false;
    },
    rackTools: (rack) => <RowForm key={rack.id} ctx={ctx} rack={rack} onDuplicate={() => duplicate(rack.id)} />,
  };
}

function RowForm({ ctx, rack, onDuplicate }: { ctx: LabCtx; rack: Rack; onDuplicate: () => void }) {
  const [dir, setDir] = useState<Dir>('front');
  const [countText, setCountText] = useState('3');
  // null: follow the default for the chosen direction until the user types a spacing.
  const [spacingText, setSpacingText] = useState<string | null>(null);
  const countId = useFieldId('row-count');
  const spacingId = useFieldId('row-gap');

  const d = DIRS.find((x) => x.id === dir)!;
  const spacing = spacingText === null ? defaultSpacing(rack, d.axis) : Number(spacingText.replace(',', '.'));
  const count = Number(countText);
  const countOk = Number.isInteger(count) && count >= 1 && count <= 20;
  const spacingOk = Number.isFinite(spacing) && spacing >= SNAP;

  // A dry run with throwaway ids: the form says up front whether the row fits.
  const layout: Layout | null = ctx.layout;
  const preview = useMemo(() => {
    if (!layout || !countOk || !spacingOk) return null;
    let n = 0;
    return arrayRack(layout, rack.id, count, d.sign * spacing, d.axis, () => `preview-${n++}`);
  }, [layout, rack.id, count, spacing, d.axis, d.sign, countOk, spacingOk]);

  const gap = spacing - sizeAlong(rack, d.axis);
  const acrossFace = (rack.rot === 0) === (d.axis === 'z');
  let hint: string;
  let bad = false;
  if (!countOk) {
    hint = 'מספר המדפים: בין 1 ל-20';
    bad = true;
  } else if (!spacingOk) {
    hint = `מרווח של ${fmtM(SNAP)} מ׳ לפחות`;
    bad = true;
  } else if (preview && !preview.ok) {
    hint = preview.reason;
    bad = true;
  } else {
    const codes = preview?.ok && preview.ids ? preview.ids.map((id) => findRack(preview.layout, id)?.code) : [];
    const span = codes.length > 1 ? ` (${codes[0]}–${codes[codes.length - 1]})` : codes[0] ? ` (${codes[0]})` : '';
    hint = `${count === 1 ? 'מדף אחד' : `${count} מדפים`}${span}, כל ${fmtM(spacing)} מ׳ ${d.label}. ${
      gap > 0 ? `רווח ביניהם ${fmtM(gap)} מ׳` : 'בלי רווח ביניהם'
    }${acrossFace && gap < AISLE_MIN ? ` — צר למלגזה (מומלץ ${fmtM(AISLE_MIN)} מ׳)` : ''}.`;
  }

  const create = () => {
    if (!ctx.layout || bad) return;
    applyCopy(ctx, arrayRack(ctx.layout, rack.id, count, d.sign * spacing, d.axis, newId), 'נוצרה שורה');
  };

  return (
    <section aria-labelledby={`${countId}-title`} className="mt-4 border-t border-line pt-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 id={`${countId}-title`} className="text-[14px] font-semibold text-ink">
          שורת מדפים
        </h3>
        <Button size="s" icon={<Copy className="size-3.5" />} onClick={onDuplicate} aria-keyshortcuts="Control+D" title="שכפל (Ctrl+D)">
          שכפל
        </Button>
      </div>

      <div role="radiogroup" aria-label="כיוון השורה" className="mb-3 grid grid-cols-4 gap-1">
        {DIRS.map((x) => (
          <button
            key={x.id}
            type="button"
            role="radio"
            aria-checked={dir === x.id}
            onClick={() => setDir(x.id)}
            className={cx(
              'inline-flex h-9 items-center justify-center gap-1 rounded-s border text-[13px] transition-colors',
              dir === x.id ? 'border-bag bg-bag-tint text-ink' : 'border-control text-ink-2 hover:bg-mist',
            )}
          >
            {x.icon}
            {x.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={countId} className="text-[13px] font-medium text-ink-2">
            כמה מדפים
          </label>
          <Input
            id={countId}
            type="number"
            numeric
            min={1}
            max={20}
            step={1}
            value={countText}
            invalid={!countOk}
            onChange={(e) => setCountText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && create()}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={spacingId} className="text-[13px] font-medium text-ink-2">
            מרווח (מרכז למרכז)
          </label>
          <Input
            id={spacingId}
            type="number"
            numeric
            min={SNAP}
            step={SNAP}
            suffix="מ׳"
            value={spacingText ?? String(spacing)}
            invalid={!spacingOk}
            onChange={(e) => setSpacingText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && create()}
          />
        </div>
      </div>

      <p className={cx('mt-2 text-[13px]', bad ? 'text-danger' : 'text-ink-2')} aria-live="polite">
        {hint}
      </p>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <Button size="s" variant="primary" icon={<Rows3 className="size-3.5" />} disabled={bad} onClick={create}>
          צור שורה
        </Button>
        {spacingText !== null && (
          <button type="button" className="text-[13px] text-ink-2 underline hover:text-ink" onClick={() => setSpacingText(null)}>
            מרווח ברירת מחדל
          </button>
        )}
        <span className="text-[12px] text-ink-3">
          <Kbd>Ctrl+C</Kbd> <Kbd>Ctrl+V</Kbd> העתקה והדבקה
        </span>
      </div>
    </section>
  );
}
