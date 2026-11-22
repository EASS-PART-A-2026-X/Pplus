import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { cx } from '@/lib/cx';
import { fmtDay, fmtDate, fmtNum } from '@/lib/format';

/* Hand-built SVG: two chart forms, both with a time series behind them (00 §7 KPI rule).
   Time runs left→right inside an LTR island, as on every Israeli ERP/Excel chart. */

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e!.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

type Pt = {
  x: Date;
  y: number;
  /** What happened at this point ("קבלה RCT-000001 · +40"): shown in the tooltip; a point with notes gets a marker. */
  notes?: string[];
};

/**
 * Stock level as a step line (stock changes in jumps, never on a slope), with the reorder
 * point as a dashed reference. Hover: crosshair + value (+ the point's notes). With `onSelect`,
 * points that carry notes get a focusable marker, and clicking the step there selects it.
 */
export function StepChart({
  points,
  height = 200,
  reference,
  referenceLabel,
  unit,
  compact,
  onSelect,
  selectHint,
  label,
}: {
  points: Pt[];
  height?: number;
  reference?: number;
  referenceLabel?: string;
  unit: string;
  compact?: boolean;
  /** Called with the index of a point that has notes (click on its step, or its marker). */
  onSelect?: (index: number) => void;
  /** Last tooltip line on a selectable point ("לחץ לפתיחת המסמך"). */
  selectHint?: string;
  /** Accessible name; defaults to "רמת מלאי לאורך זמן". */
  label?: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = compact ? { t: 8, r: 8, b: 18, l: 8 } : { t: 12, r: 12, b: 26, l: 44 };
  const W = Math.max(width, 10);
  const H = height;

  const geo = useMemo(() => {
    if (points.length < 2) return null;
    const x0 = points[0]!.x.getTime();
    const x1 = points[points.length - 1]!.x.getTime();
    const yMax = niceMax(Math.max(...points.map((p) => p.y), reference ?? 0) * 1.08);
    const sx = (t: number) => pad.l + ((t - x0) / Math.max(1, x1 - x0)) * (W - pad.l - pad.r);
    const sy = (v: number) => pad.t + (1 - Math.max(0, v) / yMax) * (H - pad.t - pad.b);
    let d = `M${sx(points[0]!.x.getTime())},${sy(points[0]!.y)}`;
    for (let i = 1; i < points.length; i++) {
      const p = points[i]!;
      d += ` H${sx(p.x.getTime())} V${sy(p.y)}`;
    }
    const area = `${d} V${sy(0)} H${sx(x0)} Z`;
    const ticks = [0, yMax / 2, yMax];
    return { sx, sy, d, area, ticks, x0, x1 };
  }, [points, reference, W, H, pad.l, pad.r, pad.t, pad.b]);

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!geo) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    let best = 0;
    let bd = Infinity;
    points.forEach((p, i) => {
      const dd = Math.abs(geo.sx(p.x.getTime()) - px);
      if (dd < bd) {
        bd = dd;
        best = i;
      }
    });
    setHover(best);
  };

  const hp = hover !== null ? points[hover] : null;
  return (
    <div ref={ref} dir="ltr" className="relative w-full select-none" style={{ height: H }}>
      {geo && width > 0 && (
        <svg
          width={W}
          height={H}
          role="img"
          aria-label={`${label ?? 'רמת מלאי לאורך זמן'}, ב${unit}`}
          onPointerMove={onMove}
          onPointerDown={onMove}
          onPointerLeave={() => setHover(null)}
          onClick={() => {
            if (onSelect && hover !== null && points[hover]?.notes?.length) onSelect(hover);
          }}
          className={cx('block touch-none', !!onSelect && !!hp?.notes?.length && 'cursor-pointer')}
        >
          {!compact &&
            geo.ticks.map((t) => (
              <g key={t}>
                <line x1={pad.l} x2={W - pad.r} y1={geo.sy(t)} y2={geo.sy(t)} stroke="var(--color-line)" strokeWidth={1} />
                <text x={pad.l - 8} y={geo.sy(t)} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--color-ink-3)" className="tnum">
                  {fmtNum(Math.round(t))}
                </text>
              </g>
            ))}
          {compact && <line x1={pad.l} x2={W - pad.r} y1={geo.sy(0)} y2={geo.sy(0)} stroke="var(--color-line)" />}
          <path d={geo.area} fill="var(--color-bag-tint)" opacity={0.7} />
          {reference !== undefined && reference > 0 && (
            <g>
              <line
                x1={pad.l}
                x2={W - pad.r}
                y1={geo.sy(reference)}
                y2={geo.sy(reference)}
                stroke="var(--color-signal)"
                strokeWidth={1.5}
                strokeDasharray="4 4"
              />
              {referenceLabel && (
                <text
                  x={W - pad.r - 2}
                  y={geo.sy(reference) - 5}
                  textAnchor="start"
                  fontSize={11}
                  fontWeight={500}
                  fill="var(--color-signal)"
                  stroke="var(--color-paper)"
                  strokeWidth={3}
                  paintOrder="stroke"
                  direction="rtl"
                >
                  {referenceLabel} {fmtNum(Math.round(reference * 10) / 10)}
                </text>
              )}
            </g>
          )}
          <path d={geo.d} fill="none" stroke="var(--color-bag)" strokeWidth={2} strokeLinejoin="round" />
          {!compact && (
            <>
              <text x={pad.l} y={H - 6} fontSize={11} fill="var(--color-ink-3)">
                {fmtDay(new Date(geo.x0))}
              </text>
              <text x={W - pad.r} y={H - 6} fontSize={11} fill="var(--color-ink-3)" textAnchor="start" direction="rtl">
                היום
              </text>
            </>
          )}
          {hp && (
            <g>
              <line
                x1={geo.sx(hp.x.getTime())}
                x2={geo.sx(hp.x.getTime())}
                y1={pad.t}
                y2={H - pad.b}
                stroke="var(--color-ink-2)"
                strokeWidth={1}
              />
              <circle
                cx={geo.sx(hp.x.getTime())}
                cy={geo.sy(hp.y)}
                r={4.5}
                fill="var(--color-bag)"
                stroke="var(--color-paper)"
                strokeWidth={2}
              />
            </g>
          )}
        </svg>
      )}
      {geo && width > 0 && onSelect && (
        <div className="pointer-events-none absolute inset-0" dir="rtl">
          {points.map((p, i) =>
            p.notes?.length ? (
              <button
                key={i}
                type="button"
                data-chart-mark
                aria-label={`${fmtDate(p.x)}: ${p.notes.join(', ')}. יתרה ${fmtNum(Math.round(p.y * 100) / 100)} ${unit}`}
                onClick={() => onSelect(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                onPointerEnter={() => setHover(i)}
                className="pointer-events-auto absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-paper bg-bag outline-offset-2 transition-transform hover:scale-125 focus-visible:scale-125"
                style={{ left: geo.sx(p.x.getTime()), top: geo.sy(p.y) }}
              />
            ) : null,
          )}
        </div>
      )}
      {hp && geo && (
        <Tip x={geo.sx(hp.x.getTime())} width={W}>
          <span className="text-ink-2">{fmtDate(hp.x)}</span>
          <strong className="tnum font-semibold">
            {fmtNum(Math.round(hp.y * 100) / 100)} {unit}
          </strong>
          {hp.notes?.map((n, i) => (
            <span key={i} className="max-w-[260px] truncate">
              {n}
            </span>
          ))}
          {onSelect && selectHint && hp.notes?.length ? <span className="text-ink-2">{selectHint}</span> : null}
        </Tip>
      )}
    </div>
  );
}

/**
 * In / out per day: received above the baseline, shipped below it. Polarity is the job,
 * so the two directions get the two brand roles: bag green in, ink out (labelled, never colour alone).
 */
export function FlowBars({
  days,
  unit,
  height = 168,
}: {
  days: { date: Date; in: number; out: number }[];
  unit: string;
  height?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const W = Math.max(width, 10);
  const pad = { t: 8, b: 22, l: 4, r: 4 };
  const max = niceMax(Math.max(1, ...days.map((d) => Math.max(d.in, d.out))));
  const mid = pad.t + (height - pad.t - pad.b) / 2;
  const half = (height - pad.t - pad.b) / 2;
  const slot = (W - pad.l - pad.r) / Math.max(1, days.length);
  const bw = Math.max(2, Math.min(14, slot - 2));
  const h = days[hover ?? -1];
  return (
    <div ref={ref} dir="ltr" className="relative w-full select-none" style={{ height }}>
      {width > 0 && (
        <svg
          width={W}
          height={height}
          role="img"
          aria-label="כניסות ויציאות לפי יום"
          onPointerLeave={() => setHover(null)}
          className="block touch-none"
        >
          {days.map((d, i) => {
            const x = pad.l + i * slot + (slot - bw) / 2;
            const hi = (d.in / max) * half;
            const ho = (d.out / max) * half;
            const dim = hover !== null && hover !== i;
            return (
              <g key={i} opacity={dim ? 0.45 : 1} onPointerEnter={() => setHover(i)}>
                <rect x={pad.l + i * slot} y={pad.t} width={slot} height={height - pad.t - pad.b} fill="transparent" />
                {hi > 0 && <rect x={x} y={mid - hi - 1} width={bw} height={hi} rx={Math.min(3, bw / 3)} fill="var(--color-bag)" />}
                {ho > 0 && <rect x={x} y={mid + 1} width={bw} height={ho} rx={Math.min(3, bw / 3)} fill="var(--color-ink-2)" />}
              </g>
            );
          })}
          <line x1={pad.l} x2={W - pad.r} y1={mid} y2={mid} stroke="var(--color-line-strong)" />
          {days.length > 0 && (
            <>
              <text x={pad.l} y={height - 6} fontSize={11} fill="var(--color-ink-3)">
                {fmtDay(days[0]!.date)}
              </text>
              <text x={W - pad.r} y={height - 6} fontSize={11} fill="var(--color-ink-3)" textAnchor="start" direction="rtl">
                היום
              </text>
            </>
          )}
        </svg>
      )}
      {h && (
        <Tip x={pad.l + (hover ?? 0) * slot + slot / 2} width={W}>
          <span className="text-ink-2">{fmtDate(h.date)}</span>
          <span className="tnum">
            נכנס <strong className="font-semibold text-bag">{fmtNum(Math.round(h.in))}</strong>
          </span>
          <span className="tnum">
            יצא <strong className="font-semibold">{fmtNum(Math.round(h.out))}</strong> {unit}
          </span>
        </Tip>
      )}
    </div>
  );
}

function Tip({ x, width, children }: { x: number; width: number; children: ReactNode }) {
  const left = Math.min(Math.max(x, 70), width - 70);
  return (
    <div
      dir="rtl"
      className="pointer-events-none absolute -top-2 z-10 flex -translate-x-1/2 -translate-y-full flex-col items-start gap-0.5 rounded-s bg-ink px-2.5 py-1.5 text-[12.5px] whitespace-nowrap text-on-accent shadow-float [&_.text-ink-2]:text-on-accent/70 [&_.text-bag]:text-[#7fd3b8]"
      style={{ left }}
    >
      {children}
    </div>
  );
}

/**
 * Stock gauge (a bullet bar): available against the reorder point. The bar grows from
 * inline-start; the tick is the reorder point. Scale per row is max(available, 2 × reorder).
 */
export function StockGauge({
  available,
  reorder,
  className,
}: {
  available: number;
  reorder: number;
  className?: string;
}) {
  const scale = Math.max(available, reorder * 2, 1);
  const pct = Math.max(0, Math.min(100, (available / scale) * 100));
  const tick = Math.min(100, (reorder / scale) * 100);
  const state = available <= 0 ? 'out' : available < reorder ? 'low' : 'ok';
  return (
    <div className={cx('relative h-2 w-full min-w-16 rounded-full bg-mist', className)} aria-hidden>
      <div
        className={cx(
          'absolute inset-y-0 start-0 rounded-full transition-[width] duration-200',
          state === 'ok' ? 'bg-bag' : state === 'low' ? 'bg-signal' : 'bg-danger',
        )}
        style={{ width: `${Math.max(pct, available > 0 ? 3 : 0)}%` }}
      />
      {reorder > 0 && (
        <div className="absolute -inset-y-1 w-0.5 rounded-full bg-ink" style={{ insetInlineStart: `calc(${tick}% - 1px)` }} />
      )}
    </div>
  );
}

/**
 * Sparkline: 30 days of on-hand as a tiny step line, with the reorder point as a faint dash.
 * Decorative next to the numbers it summarises (aria-hidden); the title gives the range.
 */
export function Sparkline({
  values,
  reference,
  width = 96,
  height = 28,
  tone = 'bag',
}: {
  values: number[];
  reference?: number;
  width?: number;
  height?: number;
  tone?: 'bag' | 'signal' | 'danger';
}) {
  if (values.length < 2) return null;
  const max = Math.max(...values, reference ?? 0, 1) * 1.1;
  const sx = (i: number) => (i / (values.length - 1)) * (width - 2) + 1;
  const sy = (v: number) => height - 2 - (Math.max(0, v) / max) * (height - 4);
  let d = `M${sx(0)},${sy(values[0]!)}`;
  values.forEach((v, i) => {
    if (i) d += ` H${sx(i)} V${sy(v)}`;
  });
  const color = tone === 'bag' ? 'var(--color-bag)' : tone === 'signal' ? 'var(--color-signal)' : 'var(--color-danger)';
  return (
    <svg width={width} height={height} aria-hidden className="block shrink-0 overflow-visible">
      <title>
        {fmtNum(Math.round(Math.min(...values)))}–{fmtNum(Math.round(Math.max(...values)))}
      </title>
      {reference !== undefined && reference > 0 && (
        <line x1={0} x2={width} y1={sy(reference)} y2={sy(reference)} stroke="var(--color-line-strong)" strokeDasharray="2 3" />
      )}
      <path d={`${d} V${height} H${sx(0)} Z`} fill={color} opacity={0.1} />
      <path d={d} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" />
      <circle cx={sx(values.length - 1)} cy={sy(values[values.length - 1]!)} r={2.25} fill={color} />
    </svg>
  );
}
