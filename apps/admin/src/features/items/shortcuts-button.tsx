import * as P from '@radix-ui/react-popover';
import { Keyboard } from 'lucide-react';
import { Kbd } from '@/components/ui';

const SHORTCUTS: readonly [keys: string[], what: string][] = [
  [['רווח'], 'פותח או סוגר תצוגה מקדימה'],
  [['Enter'], 'פותח את כרטיס המוצר'],
  [['J', 'K'], 'שורה הבאה / הקודמת'],
  [['X'], 'בוחר את השורה'],
  [['Shift'], 'עם לחיצה על התמונה: בחירת טווח'],
  [['Esc'], 'סוגר את התצוגה המקדימה'],
  [['/'], 'עובר לחיפוש'],
];

/** The list's keyboard shortcuts, one per line, a click away in the toolbar instead of a sentence under the table. */
export function ShortcutsButton() {
  return (
    <P.Root>
      <P.Trigger asChild>
        <button
          type="button"
          className="inline-flex h-8 items-center gap-1.5 rounded-s border border-control bg-paper px-3 text-[13px] font-medium whitespace-nowrap text-ink transition-colors hover:bg-mist data-[state=open]:bg-mist"
        >
          <Keyboard className="size-3.5" aria-hidden />
          קיצורים
        </button>
      </P.Trigger>
      <P.Portal>
        <P.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          aria-label="קיצורי מקלדת ברשימה"
          className="anim-pop z-50 w-72 rounded-m border border-line bg-paper p-3 shadow-float"
        >
          <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 text-[13px]">
            {SHORTCUTS.map(([keys, what]) => (
              <div key={what} className="contents">
                <dt className="flex justify-end gap-1" dir="ltr">
                  {keys.map((k) => (
                    <Kbd key={k}>{k}</Kbd>
                  ))}
                </dt>
                <dd className="text-ink-2">{what}</dd>
              </div>
            ))}
          </dl>
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}
