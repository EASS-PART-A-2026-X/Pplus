import { Copy, Crosshair, ExternalLink, Highlighter, Info, Pencil, RotateCw, Trash2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Modal } from '@/components/overlay';
import { Kbd } from '@/components/ui';
import { cx } from '@/lib/cx';
import { findRack, removeRack, rotateRack, slotCode, slotKey, type SlotRef } from '../model';
import { copyRacks } from '../tools';
import { LABS, type LabCtx, type LabId, type LabOutput } from './registry';
import { useSceneExt } from './use-scene-ext';
import './radial.css';

/*
 * Lab "radial": a right click on a rack or slot opens a ring of actions around the pointer, the way
 * action games put a wheel under one button; "?" opens a sheet of every key the map answers to.
 */

const RADIUS = 64;
/** Half the ring's reach (radius + half a button + room for its label), kept inside the stage. */
const REACH = RADIUS + 22 + 10;

type Target = { kind: 'slot'; ref: SlotRef } | { kind: 'rack'; id: string };
interface MenuState {
  x: number;
  y: number;
  target: Target;
}
interface Action {
  id: string;
  label: string;
  /** Shown beside the label and read out with it, e.g. "R". */
  keys?: string;
  /** For aria-keyshortcuts. */
  aria?: string;
  icon: ReactNode;
  danger?: boolean;
  run: () => void;
}

const ico = 'size-[18px]';
const newId = () => `r-${crypto.randomUUID().slice(0, 8)}`;

export function useRadial(ctx: LabCtx, on: boolean): LabOutput {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [sheet, setSheet] = useState(false);
  const navigate = useNavigate();

  useSceneExt(ctx.scene, on, ctx.editing, (scene, editing) => ({
    contextMenu(e, pick) {
      const rackId = pick.rackId ?? pick.ref?.rackId ?? null;
      if (!rackId) {
        setMenu(null);
        return;
      }
      const host = scene.three.host;
      const rect = host.getBoundingClientRect();
      const clamp = (v: number, size: number) => (size < REACH * 2 ? size / 2 : Math.min(size - REACH, Math.max(REACH, v)));
      setMenu({
        x: clamp(e.clientX - rect.left, rect.width),
        y: clamp(e.clientY - rect.top, rect.height),
        // While editing, the rack is what moves, so the menu is about the rack.
        target: pick.ref && !editing.current ? { kind: 'slot', ref: pick.ref } : { kind: 'rack', id: rackId },
      });
    },
    dispose() {
      setMenu(null);
    },
  }));

  // Switching the lab off (or into / out of edit mode) leaves no menu or sheet behind.
  useEffect(() => {
    setMenu(null);
    if (!on) setSheet(false);
  }, [on, ctx.editing]);

  const stage = () => ctx.scene?.three.host.closest<HTMLElement>('.wh-stage') ?? null;

  // The sheet has no trigger button to hand focus back to, so give it back to the map.
  const sheetWasOpen = useRef(false);
  useEffect(() => {
    if (sheetWasOpen.current && !sheet) requestAnimationFrame(() => stage()?.focus({ preventScroll: true }));
    sheetWasOpen.current = sheet;
  });
  const close = (refocus = true) => {
    setMenu(null);
    if (refocus) stage()?.focus({ preventScroll: true });
  };

  if (!on) return {};

  const actions = menu ? actionsFor(ctx, menu.target, navigate) : null;
  const code = menu && ctx.layout ? targetCode(ctx, menu.target) : null;

  return {
    onKey: (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (e.key === '?' || (e.code === 'Slash' && e.shiftKey)) {
        e.preventDefault();
        setMenu(null);
        setSheet(true);
        return true;
      }
      if (e.key === 'Escape' && menu) {
        close();
        return true;
      }
      return false;
    },
    overlay: (
      // Keys pressed inside the menu or the sheet stay there: they bubble (through the React tree,
      // portals included) to the stage, where "R" or an arrow would edit the selected rack.
      <div className="contents" onKeyDown={(e) => e.stopPropagation()}>
        {menu && actions && code && (
          <RadialMenu key={`${menu.x},${menu.y}`} x={menu.x} y={menu.y} code={code} actions={actions} onClose={close} />
        )}
        <Modal open={sheet} onOpenChange={setSheet} title="מקשי קיצור" width={640}>
          <ShortcutSheet />
        </Modal>
      </div>
    ),
  };
}

function targetCode(ctx: LabCtx, t: Target): string | null {
  const rack = ctx.layout && findRack(ctx.layout, t.kind === 'slot' ? t.ref.rackId : t.id);
  if (!rack) return null;
  return t.kind === 'slot' ? slotCode(rack, t.ref.level, t.ref.bay) : rack.code;
}

function actionsFor(ctx: LabCtx, t: Target, navigate: (to: string) => void): Action[] | null {
  const layout = ctx.layout;
  if (!layout) return null;
  const scene = ctx.scene;
  if (t.kind === 'slot') {
    const { ref } = t;
    if (!findRack(layout, ref.rackId)) return null;
    const itemId = layout.assign[slotKey(ref)];
    const item = itemId ? ctx.itemById.get(itemId) : undefined;
    const list: Action[] = [
      { id: 'details', label: 'פרטי התא', icon: <Info className={ico} aria-hidden />, run: () => ctx.setSelection({ kind: 'slot', ref }) },
    ];
    if (item)
      list.push({
        id: 'mark',
        label: 'סמן את המוצר',
        icon: <Highlighter className={ico} aria-hidden />,
        run: () => ctx.setHighlight(item.id),
      });
    list.push({ id: 'focus', label: 'התמקד', icon: <Crosshair className={ico} aria-hidden />, run: () => scene?.focusSlot(ref) });
    if (item)
      list.push({
        id: 'item',
        label: 'לדף המוצר',
        icon: <ExternalLink className={ico} aria-hidden />,
        run: () => navigate(`/items/${item.id}`),
      });
    list.push({
      id: 'edit',
      label: 'ערוך פריסה',
      icon: <Pencil className={ico} aria-hidden />,
      run: () => {
        ctx.startEdit();
        ctx.setSelection({ kind: 'rack', id: ref.rackId });
      },
    });
    return list;
  }

  const { id } = t;
  if (!findRack(layout, id)) return null;
  const details: Action = {
    id: 'details',
    label: ctx.editing ? 'פרטים' : 'פרטי המדף',
    icon: <Info className={ico} aria-hidden />,
    run: () => ctx.setSelection({ kind: 'rack', id }),
  };
  if (!ctx.editing)
    return [
      details,
      { id: 'focus', label: 'התמקד', icon: <Crosshair className={ico} aria-hidden />, run: () => scene?.focusRack(id) },
      {
        id: 'edit',
        label: 'ערוך פריסה',
        icon: <Pencil className={ico} aria-hidden />,
        run: () => {
          ctx.startEdit();
          ctx.setSelection({ kind: 'rack', id });
        },
      },
    ];
  return [
    {
      id: 'rotate',
      label: 'סובב',
      keys: 'R',
      aria: 'R',
      icon: <RotateCw className={ico} aria-hidden />,
      run: () => ctx.apply(rotateRack(layout, id)) && ctx.setSelection({ kind: 'rack', id }),
    },
    {
      id: 'duplicate',
      label: 'שכפל',
      keys: 'Ctrl+D',
      aria: 'Control+D',
      icon: <Copy className={ico} aria-hidden />,
      run: () => {
        const r = copyRacks(layout, [id], newId);
        if (ctx.apply(r) && r.ok && r.ids?.[0]) ctx.setSelection({ kind: 'rack', id: r.ids[0] });
      },
    },
    {
      id: 'remove',
      label: 'הסר',
      keys: 'Del',
      aria: 'Delete',
      danger: true,
      icon: <Trash2 className={ico} aria-hidden />,
      run: () => {
        if (ctx.apply(removeRack(layout, id)) && ctx.selection?.kind === 'rack' && ctx.selection.id === id) ctx.setSelection(null);
      },
    },
    details,
  ];
}

function RadialMenu({
  x,
  y,
  code,
  actions,
  onClose,
}: {
  x: number;
  y: number;
  code: string;
  actions: Action[];
  onClose: (refocus?: boolean) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    items.current[0]?.focus({ preventScroll: true });
  }, []);

  // A press anywhere else, a wheel (the camera moves away from under the ring) or losing the
  // window closes it.
  useEffect(() => {
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) onCloseRef.current(false);
    };
    const blur = () => onCloseRef.current(false);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('wheel', outside, { capture: true, passive: true });
    window.addEventListener('blur', blur);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('wheel', outside, true);
      window.removeEventListener('blur', blur);
    };
  }, []);

  const n = actions.length;
  const move = (from: number, by: number) => items.current[(from + by + n) % n]?.focus();
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const at = items.current.findIndex((b) => b === document.activeElement);
    // Around the ring, clockwise from the top: right/down go on, left/up go back.
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') move(at, 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') move(at, -1);
    else if (e.key === 'Home') items.current[0]?.focus();
    else if (e.key === 'End') items.current[n - 1]?.focus();
    else if (e.key === 'Escape') onClose();
    else if (e.key === 'Tab') onClose(false);
    else return;
    if (e.key !== 'Tab') e.preventDefault();
  };

  return (
    <div
      ref={root}
      role="menu"
      aria-label={`פעולות עבור ${code}`}
      className="rd-menu"
      style={{ left: x - REACH, top: y - REACH, width: REACH * 2, height: REACH * 2 }}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="rd-ring">
        <span className="rd-center" aria-hidden>
          {code}
        </span>
        {actions.map((a, i) => {
          const angle = -Math.PI / 2 + (i * 2 * Math.PI) / n; // clockwise from the top
          const ux = Math.cos(angle);
          const uy = Math.sin(angle);
          const ax = Math.abs(ux) < 0.35 ? 0 : Math.sign(ux);
          const ay = Math.abs(uy) < 0.35 ? 0 : Math.sign(uy);
          return (
            <button
              key={a.id}
              ref={(el) => {
                items.current[i] = el;
              }}
              type="button"
              role="menuitem"
              tabIndex={i === 0 ? 0 : -1}
              aria-label={a.keys ? `${a.label} (${a.keys})` : a.label}
              aria-keyshortcuts={a.aria}
              className={cx('rd-item', a.danger && 'is-danger')}
              style={{ transform: `translate(${ux * RADIUS}px, ${uy * RADIUS}px)` }}
              onClick={() => {
                onClose();
                a.run();
              }}
            >
              {a.icon}
              <span
                className="rd-label"
                aria-hidden
                style={{
                  transform: `translate(${-50 + 50 * ax}%, ${-50 + 50 * ay}%) translate(${ax * 28}px, ${ay * 28}px)`,
                }}
              >
                {a.label}
                {a.keys && <span className="kbd-hint">{a.keys}</span>}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ── The shortcut sheet ──────────────────────────────────────────────── */

type Row = [keys: string[], what: string];

const NAV: Row[] = [
  [['גרירה'], 'סיבוב המבט (בתלת־ממד)'],
  [['גרירה ימנית'], 'הזזת המבט'],
  [['גלגלת'], 'התקרבות והתרחקות'],
  [['לחיצה'], 'בחירת מדף או תא'],
  [['Esc'], 'ביטול הבחירה, ואחריה ניקוי הסימון'],
  [['Ctrl+K'], 'חיפוש ופקודות בכל המערכת'],
];

const EDIT: Row[] = [
  [['גרירה'], 'הזזת מדף'],
  [['←', '↑', '→', '↓'], 'הזזת המדף הנבחר בחצי מטר'],
  [['R'], 'סיבוב המדף הנבחר'],
  [['Delete'], 'הסרת המדף הנבחר'],
  [['Ctrl+Z'], 'ביטול הפעולה האחרונה'],
];

/** Keys each experimental feature adds. Features without keys show their one-line hint instead. */
const LAB_KEYS: Partial<Record<LabId, Row[]>> = {
  xray: [
    [['X'], 'שקיפות לכל המדפים'],
    [['PgUp', 'PgDn'], 'עד איזו קומה להציג'],
  ],
  lenses: [[['1–6'], 'מעבר בין עדשות הצבע']],
  multiselect: [
    [['Shift+גרירה'], 'בחירת כמה מדפים'],
    [['Shift+לחיצה'], 'הוספה לבחירה'],
    [['Ctrl+A'], 'בחירת כל המדפים'],
  ],
  copy: [
    [['Ctrl+C'], 'העתקת המדף הנבחר'],
    [['Ctrl+V'], 'הדבקה במקום הפנוי הקרוב'],
    [['Ctrl+D'], 'שכפול המדף הנבחר'],
  ],
  radial: [
    [['לחיצה ימנית'], 'תפריט פעולות למדף או לתא'],
    [['?'], 'החלון הזה'],
  ],
};

function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {keys.map((k) => (
        <span key={k} className="ltr">
          <Kbd>{k}</Kbd>
        </span>
      ))}
    </span>
  );
}

function Group({ title, rows, note }: { title: string; rows?: Row[]; note?: string }) {
  return (
    <section>
      <h3>{title}</h3>
      {rows ? (
        <dl>
          {rows.map(([keys, what]) => (
            <div key={what} className="contents">
              <dt>
                <Keys keys={keys} />
              </dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-[14px] text-ink-2">{note}</p>
      )}
    </section>
  );
}

function ShortcutSheet() {
  return (
    <div className="rd-keys">
      <Group title="ניווט" rows={NAV} />
      <Group title="עריכה (אחרי ״ערוך פריסה״)" rows={EDIT} />
      <p className="text-[13px] text-ink-3">
        תכונות ניסיוניות (כפתור ״ניסיוני״) — מופיעות כאן גם אם כיביתם חלק מהן.
      </p>
      {LABS.map((l) => (
        <Group key={l.id} title={l.name} rows={LAB_KEYS[l.id]} note={l.hint} />
      ))}
    </div>
  );
}
