import { useEffect, useMemo, useState, type ReactNode } from 'react';
import * as THREE from 'three';
import { useRecentMoves } from '@/api/hooks';
import { Kbd } from '@/components/ui';
import { cx } from '@/lib/cx';
import { SCENE_COLORS, type ColorMode } from '../scene';
import { pickHeat } from '../tools';
import type { LabCtx, LabOutput } from './registry';
import { useSceneExt } from './use-scene-ext';

/*
 * Lab "lenses": six colour lenses on the number keys. 1–3 are the built-in colour modes; 4–6 colour
 * through the scene's slotColor hook: low stock, pick frequency (shipments in 30 days) and idle
 * stock (no move in 60 days). Movement history is fetched only while a lens needs it.
 */

type Own = 'low' | 'heat' | 'idle';
type LensId = ColorMode | Own;

const LENSES: { id: LensId; key: string; label: string }[] = [
  { id: 'real', key: '1', label: 'מוצר' },
  { id: 'zone', key: '2', label: 'אזור' },
  { id: 'fill', key: '3', label: 'מילוי' },
  { id: 'low', key: '4', label: 'מלאי נמוך' },
  { id: 'heat', key: '5', label: 'תדירות ליקוט' },
  { id: 'idle', key: '6', label: 'מלאי עומד' },
];

const HEAT_DAYS = 30;
const IDLE_DAYS = 60;

const NEUTRAL = '#D5DCD9';
const PALE = '#E8ECEA';
const IDLE = '#3F5F8F';
/** Sequential cool → hot. */
const HEAT_RAMP = ['#CFE0EC', '#8FB8D6', '#E9C46A', '#E08A3C', '#B5462F'];
const HEAT_COLORS = HEAT_RAMP.map((h) => new THREE.Color(h));

const neutral = new THREE.Color(NEUTRAL);
const pale = new THREE.Color(PALE);
const amber = new THREE.Color(SCENE_COLORS.signal);
const idleColor = new THREE.Color(IDLE);

function heatColor(t: number) {
  const x = Math.min(0.9999, Math.max(0, t)) * (HEAT_COLORS.length - 1);
  const i = Math.floor(x);
  return HEAT_COLORS[i]!.clone().lerp(HEAT_COLORS[i + 1]!, x - i);
}

interface LensState {
  lens: Own | null;
  heat: Map<string, number> | null;
  moved: Set<string> | null;
}

export function useLenses(ctx: LabCtx, on: boolean): LabOutput {
  const { scene, layout, colorMode, setColorMode, items } = ctx;
  const [own, setOwn] = useState<Own | null>(null);
  const lens: Own | null = on ? own : null;
  const needMoves = lens === 'heat' || lens === 'idle';
  const movesQ = useRecentMoves(IDLE_DAYS, undefined, needMoves);

  const data = useMemo(() => {
    if (!movesQ.data) return null;
    const since = new Date(Date.now() - HEAT_DAYS * 86_400_000).toISOString();
    const recent = movesQ.data.filter((m) => m.occurred_at >= since);
    const moved = new Set(movesQ.data.map((m) => m.item_id));
    return { heat: pickHeat(recent).heat, moved };
  }, [movesQ.data]);

  useSceneExt<LensState>(scene, on, { lens, heat: data?.heat ?? null, moved: data?.moved ?? null }, (_s, latest) => ({
    slotColor({ st, low }) {
      const { lens: l, heat, moved } = latest.current;
      if (l === 'low') return low ? amber : neutral;
      if (l === 'heat') {
        const h = heat?.get(st.itemId);
        return h === undefined ? pale : heatColor(h);
      }
      if (l === 'idle') {
        if (!moved) return neutral;
        return st.qty > 0 && !moved.has(st.itemId) ? idleColor : neutral;
      }
      return undefined;
    },
  }));

  // Repaint whenever what the lens shows changes (attach/detach repaint on their own).
  useEffect(() => {
    if (on) scene?.repaint();
  }, [scene, on, lens, data]);

  useEffect(() => {
    if (!on) setOwn(null);
  }, [on]);

  if (!on || !layout) return {};

  const active: LensId = lens ?? colorMode;
  const choose = (id: LensId) => {
    if (id === 'real' || id === 'zone' || id === 'fill') {
      setOwn(null);
      setColorMode(id);
    } else setOwn(id);
  };

  const stockedIds = new Set(Object.values(ctx.stock).filter((s) => s.qty > 0).map((s) => s.itemId));

  let legend: ReactNode;
  if (lens === 'low') {
    const n = items.filter((i) => i.low && stockedIds.has(i.id)).length;
    legend = (
      <LegendBox>
        <span className="inline-flex items-center gap-1.5">
          <Swatch color={`#${amber.getHexString()}`} /> מתחת לנקודת הזמנה <span className="tnum text-ink-3">({n})</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Swatch color={NEUTRAL} /> שאר המלאי
        </span>
      </LegendBox>
    );
  } else if (lens === 'heat' || lens === 'idle') {
    if (movesQ.isError) legend = <LegendBox>לא ניתן לטעון את התנועות</LegendBox>;
    else if (!data) legend = <LegendBox>טוען…</LegendBox>;
    else if (lens === 'heat')
      legend = (
        <LegendBox>
          <span>ליקוטים ב־{HEAT_DAYS} יום:</span>
          <span className="inline-flex items-center gap-2">
            מעט
            <span className="flex overflow-hidden rounded-[2px]" aria-hidden>
              {HEAT_RAMP.map((c) => (
                <span key={c} className="h-3 w-5" style={{ background: c }} />
              ))}
            </span>
            הרבה
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Swatch color={PALE} /> לא נשלח
          </span>
        </LegendBox>
      );
    else {
      const n = [...stockedIds].filter((id) => !data.moved.has(id)).length;
      legend = (
        <LegendBox>
          <span className="inline-flex items-center gap-1.5">
            <Swatch color={IDLE} /> ללא תנועה {IDLE_DAYS} יום <span className="tnum text-ink-3">({n})</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Swatch color={NEUTRAL} /> זז לאחרונה
          </span>
        </LegendBox>
      );
    }
  }

  return {
    onKey(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      const l = LENSES.find((x) => x.key === e.key);
      if (!l) return false;
      e.preventDefault();
      choose(l.id);
      return true;
    },
    colorControl: (
      <div role="radiogroup" aria-label="עדשה" className="wh-float flex max-w-full flex-wrap gap-0.5 p-1">
        {LENSES.map((l) => (
          <button
            key={l.id}
            type="button"
            role="radio"
            aria-checked={active === l.id}
            aria-keyshortcuts={l.key}
            onClick={() => choose(l.id)}
            className={cx(
              'inline-flex h-9 items-center gap-1.5 rounded-s px-2.5 text-[13px] font-medium whitespace-nowrap transition-colors duration-150',
              active === l.id ? 'bg-ink text-white [&_.kbd]:border-white/30 [&_.kbd]:bg-transparent [&_.kbd]:text-white' : 'text-ink-2 hover:bg-mist hover:text-ink',
            )}
          >
            <Kbd>{l.key}</Kbd>
            {l.label}
          </button>
        ))}
      </div>
    ),
    legend,
  };
}

function LegendBox({ children }: { children: ReactNode }) {
  return (
    <div role="note" aria-label="מקרא העדשה" className="wh-float flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[13px] text-ink-2 max-md:hidden">
      {children}
    </div>
  );
}

function Swatch({ color }: { color: string }) {
  return <span className="inline-block size-3 shrink-0 rounded-[2px]" style={{ background: color }} aria-hidden />;
}
