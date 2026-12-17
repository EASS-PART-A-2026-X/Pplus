import { usePathEnabled } from '@/lib/capability-gate';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { Modal } from './overlay';
import { Kbd } from './ui';

/**
 * Keyboard shortcuts (G-6). One registry drives the global handler, the `?` sheet and the hints in
 * the command palette, so a key shown anywhere is a key that works.
 *
 * Sequences are two keys within 1.2 s, Linear/GitHub style: `G` then a letter goes to a screen,
 * `N` then a letter creates. Keys are matched by physical position (`KeyboardEvent.code`), so they
 * work on a Hebrew layout too.
 */
export type Seq = { prefix: 'g' | 'n'; key: string; to: string; label: string };

export const GO: Seq[] = [
  { prefix: 'g', key: 't', to: '/today', label: 'היום' },
  { prefix: 'g', key: 'w', to: '/warehouse', label: 'מפת המחסן' },
  { prefix: 'g', key: 'i', to: '/items', label: 'מוצרים' },
  { prefix: 'g', key: 'r', to: '/receipts', label: 'קבלות' },
  { prefix: 'g', key: 's', to: '/shipments', label: 'משלוחים' },
  { prefix: 'g', key: 'a', to: '/adjustments', label: 'התאמות' },
  { prefix: 'g', key: 'x', to: '/transfers', label: 'העברות' },
  { prefix: 'g', key: 'm', to: '/moves', label: 'תנועות מלאי' },
  { prefix: 'g', key: 'c', to: '/customers', label: 'לקוחות' },
  { prefix: 'g', key: 'p', to: '/suppliers', label: 'ספקים' },
  { prefix: 'g', key: 'h', to: '/settings', label: 'הגדרות' },
];

export const NEW: Seq[] = [
  { prefix: 'n', key: 'r', to: '/receipts/new', label: 'קבלת סחורה חדשה' },
  { prefix: 'n', key: 's', to: '/shipments/new', label: 'משלוח חדש' },
  { prefix: 'n', key: 'a', to: '/adjustments/new', label: 'התאמת מלאי חדשה' },
  { prefix: 'n', key: 't', to: '/transfers/new', label: 'העברה חדשה' },
  { prefix: 'n', key: 'i', to: '/items/new', label: 'מוצר חדש' },
];

/** Keys to show for a route, if it has a sequence (for the palette's hints). */
export function keysFor(to: string): string[] | undefined {
  const s = [...NEW, ...GO].find((x) => x.to === to);
  return s ? [s.prefix.toUpperCase(), s.key.toUpperCase()] : undefined;
}

const isMac = () => typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);

type Row = [keys: string[][], text: string];
function sheet(enabled: (to: string) => boolean): { title: string; rows: Row[] }[] {
  const mod = isMac() ? '⌘' : 'Ctrl';
  return [
    {
      title: 'כללי',
      rows: [
        [[[mod, 'K']], 'חיפוש ופעולות'],
        [[['Alt', 'J']], 'פתיחה וסגירה של העוזר'],
        [[['?']], 'דף הקיצורים הזה'],
        [[['/']], 'מעבר לשדה הסינון בעמוד'],
        [[['Esc']], 'סגירת חלון או תפריט'],
      ],
    },
    { title: 'מעבר למסך', rows: GO.filter((s) => enabled(s.to)).map((s) => [[['G'], [s.key.toUpperCase()]], s.label]) },
    { title: 'יצירה', rows: NEW.filter((s) => enabled(s.to)).map((s) => [[['N'], [s.key.toUpperCase()]], s.label]) },
    {
      title: 'ברשימות',
      rows: [
        [[['J'], ['K']], 'שורה הבאה / הקודמת'],
        [[['Enter']], 'פתיחת השורה'],
        [[['E']], 'הסבר המספר („למה המספר הזה”)'],
      ],
    },
  ];
}

/**
 * Renders `[['G'], ['I']]` as a sequence ("G ואז I", read in the page's direction) and
 * `[['Ctrl','K']]` as a chord (always left to right, as printed on the keyboard).
 */
export function KeyCombo({ keys, compact }: { keys: string[][]; compact?: boolean }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      {keys.map((chord, i) => (
        <span key={i} className="inline-flex items-center gap-1">
          {i > 0 && !compact && <span className="text-[11.5px] text-ink-2">ואז</span>}
          <span dir="ltr" className="inline-flex items-center gap-1">
            {chord.map((k) => (
              <Kbd key={k}>{k}</Kbd>
            ))}
          </span>
        </span>
      ))}
    </span>
  );
}

export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const enabled = usePathEnabled();
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="קיצורי מקלדת" width={640}>
      <p className="-mt-1 mb-4 text-[13.5px] text-ink-2">
        מקשים ברצף (G ואז I) נלחצים אחד אחרי השני, לא יחד. הקיצורים לא פועלים בזמן הקלדה בשדה.
      </p>
      <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
        {sheet(enabled).map((g) => (
          <section key={g.title} aria-label={g.title}>
            <h3 className="mb-1.5 text-[12.5px] font-medium text-ink-2">{g.title}</h3>
            <ul className="divide-y divide-line">
              {g.rows.map(([keys, text]) => (
                <li key={text} className="flex min-h-9 items-center justify-between gap-3 text-[14px]">
                  <span>{text}</span>
                  <KeyCombo keys={keys} />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Modal>
  );
}

/** Where single keys belong to the focused widget: typing, dialogs, and `role=application` (the warehouse map owns its keys, with or without its labs). */
const TYPING = 'input,textarea,select,[contenteditable=true],[contenteditable=""],[role=dialog],[role=application]';

/**
 * ⌘K / Ctrl+K palette (also while typing); "?" the shortcut sheet; "/" focuses the page filter;
 * G/N sequences. A key that a screen already handled (`preventDefault`, e.g. the warehouse map's
 * own "?" sheet or its R-to-rotate) is left to that screen.
 */
export function useGlobalShortcuts({
  openPalette,
  openHelp,
  toggleAssistant,
}: {
  openPalette: () => void;
  openHelp: () => void;
  /** Alt+J, also while typing. (Ctrl+J is the browser's Downloads.) */
  toggleAssistant?: () => void;
}) {
  const navigate = useNavigate();
  const enabled = usePathEnabled();
  const cbs = useRef({ openPalette, openHelp, toggleAssistant, navigate, enabled });
  cbs.current = { openPalette, openHelp, toggleAssistant, navigate, enabled };
  useEffect(() => {
    let pending: { prefix: 'g' | 'n'; at: number } | null = null;
    /** Run after every other listener of this event has had its turn. */
    const unlessHandled = (e: KeyboardEvent, run: () => void) => setTimeout(() => !e.defaultPrevented && run(), 0);
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.code === 'KeyK') {
        e.preventDefault();
        cbs.current.openPalette();
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyJ' && cbs.current.toggleAssistant) {
        e.preventDefault();
        if (!e.repeat) cbs.current.toggleAssistant();
        return;
      }
      const el = e.target as HTMLElement | null;
      if (el?.closest?.(TYPING) || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      if (e.key === '?' || (e.code === 'Slash' && e.shiftKey)) {
        pending = null;
        unlessHandled(e, () => cbs.current.openHelp());
        return;
      }
      if (e.key === '/') {
        const f = document.querySelector<HTMLInputElement>('[data-page-filter]');
        if (f) {
          e.preventDefault();
          f.focus();
          f.select();
        }
        return;
      }
      if (e.shiftKey) return;
      const k = e.code.replace('Key', '').toLowerCase();
      const now = Date.now();
      if (pending && now - pending.at < 1200) {
        const p = pending.prefix;
        pending = null;
        const hit = (p === 'g' ? GO : NEW).find((s) => s.key === k && cbs.current.enabled(s.to));
        if (hit) unlessHandled(e, () => cbs.current.navigate(hit.to));
        return;
      }
      pending = k === 'g' || k === 'n' ? { prefix: k, at: now } : null;
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
