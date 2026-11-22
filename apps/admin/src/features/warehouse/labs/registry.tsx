import * as P from '@radix-ui/react-popover';
import * as Sw from '@radix-ui/react-switch';
import { FlaskConical } from 'lucide-react';
import { useCallback, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui';
import type { PanelTab } from '../inspector';
import type { EditResult, Item, Layout, Rack, StockMap } from '../model';
import type { ColorMode, Selection, ViewMode, WarehouseScene } from '../scene';

/*
 * Experimental map features ("Labs"). Each one lives in its own file in this folder and is switched
 * on or off here, per browser. To drop a feature for good: delete its file, its entry in LABS, and
 * the line in src/pages/warehouse.tsx marked `// lab: <id>`.
 */

export const LABS = [
  { id: 'xray', name: 'שקיפות וחיתוך קומות', hint: 'מדפים שמסתירים את הבחירה נעשים שקופים. X — שקוף הכל, PgUp/PgDn — עד איזו קומה להציג.', from: 'קירות שנעלמים במשחקי בנייה וטקטיקה' },
  { id: 'lenses', name: 'עדשות צבע (1–6)', hint: 'מוצר, אזור, מילוי, מלאי נמוך, תדירות ליקוט, מלאי עומד — מקש אחד לכל עדשה.', from: 'שכבות מידע במשחקי בניית ערים' },
  { id: 'placement', name: 'עזרי הצבה בגרירה', hint: 'קווי יישור ומגנט לקצוות של מדפים שכנים, ורצועת מעבר מלגזה שמזהירה כשהמעבר צר.', from: 'תצוגת "רוח" ירוקה/אדומה במשחקי בנייה' },
  { id: 'minimap', name: 'מפה מוקטנת ומבטים שמורים', hint: 'תוכנית הרצפה בפינה עם מסגרת המבט (לחיצה מזיזה את המבט). Alt+Shift+ספרה שומר מבט, Alt+ספרה חוזר אליו.', from: 'מפה מוקטנת וסימניות מצלמה במשחקי אסטרטגיה' },
  { id: 'plan', name: 'מצב תוכנית', hint: 'בעריכה רואים מה השתנה מול הפריסה השמורה, ולפני שמירה — סיכום, כולל משטחים שיצטרכו לזוז.', from: 'שכבת שרטוט במשחקי ניהול' },
  { id: 'copy', name: 'העתקה ושורת מדפים', hint: 'Ctrl+C / Ctrl+V / Ctrl+D להעתקת מדפים, ו"שורה" שמשכפלת מדף כמה פעמים במרווח קבוע.', from: 'שרטוטים במשחקי מפעלים' },
  { id: 'radial', name: 'תפריט עגול ומקשי קיצור', hint: 'לחיצה ימנית על מדף או תא פותחת תפריט פעולות; ? מציג את כל המקשים.', from: 'תפריטי פעולה במשחקי פעולה ואסטרטגיה' },
  { id: 'route', name: 'מסלול ליקוט', hint: 'בוחרים משלוח פתוח ורואים על הרצפה את מסלול ההליכה מהרמפה דרך כל התאים, עם מרחק.', from: 'קווי נקודות דרך במשחקי אסטרטגיה' },
  { id: 'live', name: 'משוב חי', hint: 'כשהמלאי משתנה, מספר צף (+40 / −12) עולה מהתא והתא פועם; בחירה זוהרת ומדף "נוחת" כשמניחים אותו.', from: 'מספרים צפים ואפקטים במשחקים' },
] as const;

export type LabId = (typeof LABS)[number]['id'];

const KEY = 'pplus.warehouse.labs.v1';

function read(): Partial<Record<LabId, boolean>> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Record<LabId, boolean>>;
  } catch {
    return {};
  }
}

/**
 * Labs are hidden from customers (WH-2): they exist only with `?labs=1` in the URL or
 * localStorage `pplus.labs` = '1'. Read once per page visit.
 */
export function labsEnabled(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('labs') === '1' || localStorage.getItem('pplus.labs') === '1';
  } catch {
    return false;
  }
}

/** Feature flags for the map. With labs enabled, everything is on until switched off. */
export function useLabs() {
  const [enabled] = useState(labsEnabled);
  const [flags, setFlags] = useState(read);
  const on = useCallback((id: LabId) => enabled && flags[id] !== false, [enabled, flags]);
  const set = useCallback((id: LabId, v: boolean) => {
    setFlags((f) => {
      const next = { ...f, [id]: v };
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        /* private window: the switch still works for this visit */
      }
      return next;
    });
  }, []);
  return { on, set, enabled };
}

export type Labs = ReturnType<typeof useLabs>;

/** What every lab hook gets from the page. */
export interface LabCtx {
  /** The live scene, or null before WebGL is up (or when it is unavailable). */
  scene: WarehouseScene | null;
  layout: Layout | null;
  /** The layout as it was when the edit session started (null outside edit mode). */
  editStart: Layout | null;
  stock: StockMap;
  items: Item[];
  itemById: Map<string, Item>;
  selection: Selection;
  setSelection: (s: Selection) => void;
  editing: boolean;
  startEdit: () => void;
  /** Applies an edit with undo; toasts the reason and returns false when refused. */
  apply: (r: EditResult) => boolean;
  highlightId: string | null;
  setHighlight: (id: string | null) => void;
  colorMode: ColorMode;
  setColorMode: (m: ColorMode) => void;
  view: ViewMode;
  setView: (v: ViewMode) => void;
}

/** A key handler sees stage keys before the page does; return true to claim the key. */
export type KeyHandler = (e: KeyboardEvent<HTMLDivElement>) => boolean;

/**
 * What a lab hook may give back. Every field is optional; the page renders each in a fixed place.
 */
export interface LabOutput {
  onKey?: KeyHandler;
  /** Absolutely positioned content inside the map stage (minimap, slicer, menus). */
  overlay?: ReactNode;
  /** Replaces the built-in colour-mode control at the top of the stage. */
  colorControl?: ReactNode;
  /** Replaces the built-in legend at the bottom of the stage (not shown while dragging). */
  legend?: ReactNode;
  /** A button in the map's control column, under the zoom buttons. */
  mapControl?: ReactNode;
  /** Extra buttons in the header while editing. */
  editToolbar?: ReactNode;
  /** A card at the top of the side panel's overview (no selection). */
  overviewCard?: ReactNode;
  /** A tab of its own in the side panel's icon tabs. */
  panelTab?: PanelTab;
  /** Replaces the whole side panel while set (e.g. an open pick route). */
  aside?: ReactNode;
  /** Extra controls in the rack panel while editing. */
  rackTools?: (rack: Rack) => ReactNode;
  /** Status text shown in place of the legend while dragging a rack (warnings). */
  dragNote?: string | null;
  /** Called with the real save; return true to take over (e.g. show a summary first). */
  interceptSave?: (save: () => void) => boolean;
  /** Group drag: validate / finish a drag of rack `id` to (x, z). Return undefined to leave it to the page. */
  dragValidate?: (id: string, x: number, z: number) => string | null | undefined;
  dragEnd?: (id: string, x: number, z: number) => boolean;
}

export function LabsPanel({ labs }: { labs: Labs }) {
  const count = LABS.filter((l) => labs.on(l.id)).length;
  if (!labs.enabled) return null;
  return (
    <P.Root>
      <P.Trigger asChild>
        <Button variant="quiet" icon={<FlaskConical className="size-4" />} data-guide="wh-labs">
          ניסיוני <span className="tnum text-ink-2">{count}/{LABS.length}</span>
        </Button>
      </P.Trigger>
      <P.Portal>
        <P.Content
          align="end"
          sideOffset={6}
          dir="rtl"
          aria-label="תכונות ניסיוניות במפה"
          className="anim-pop z-50 max-h-[min(70dvh,640px)] w-[min(92vw,420px)] overflow-y-auto rounded-m border border-line bg-paper p-1 shadow-float"
        >
          <p className="px-3 pt-2.5 pb-2 text-[13px] text-ink-2">תכונות לניסיון. כבו את מה שלא עוזר — ההגדרה נשמרת בדפדפן הזה.</p>
          <ul>
            {LABS.map((l) => (
              <li key={l.id} className="flex items-start gap-3 rounded-s px-3 py-2.5 hover:bg-mist">
                <div className="min-w-0 flex-1">
                  <div className="text-[14px] font-medium text-ink">{l.name}</div>
                  <div className="text-[13px] text-ink-2">{l.hint}</div>
                  <div className="mt-0.5 text-[12px] text-ink-3">בהשראת: {l.from}</div>
                </div>
                <Sw.Root
                  checked={labs.on(l.id)}
                  onCheckedChange={(v) => labs.set(l.id, v)}
                  aria-label={l.name}
                  className="relative mt-0.5 h-6 w-11 shrink-0 rounded-full border border-control bg-mist transition-colors data-[state=checked]:border-bag data-[state=checked]:bg-bag"
                >
                  <Sw.Thumb className="absolute start-[1px] top-[1px] block size-5 rounded-full bg-paper shadow-sm transition-[inset-inline-start] duration-150 data-[state=checked]:start-[21px]" />
                </Sw.Root>
              </li>
            ))}
          </ul>
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}
