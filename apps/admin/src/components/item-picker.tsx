import * as P from '@radix-ui/react-popover';
import { Command } from 'cmdk';
import { ChevronDown } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Item } from '@/api/client';
import { useAllItems } from '@/api/hooks';
import { cx } from '@/lib/cx';
import { fmtQty } from '@/lib/format';
import { stockState } from '@/lib/stock';
import { BidiText } from './bidi';

const PLACEHOLDER = 'בחר מוצר או סרוק ברקוד';
/** The name as BidiText shows it (75x90 → 75×90), so the accessible name matches the visible text. */
const normalizeDims = (t: string) => t.replace(/(\d)\s*[xX×]\s*(\d)/g, '$1×$2');

const norm = (s: string) => s.toLowerCase().replace(/[×x*]/g, 'x').replace(/[״"׳']/g, '');

/** Item combobox: matches name, SKU, barcode and spec tokens ("75x90 28"). */
export function ItemPicker({
  value,
  onChange,
  invalid,
  exclude,
  autoFocus,
  label = 'מוצר',
  id,
}: {
  value: string | null;
  onChange: (item: Item) => void;
  invalid?: boolean;
  exclude?: string[];
  autoFocus?: boolean;
  label?: string;
  /** On the trigger button, so a page can move focus to it (document editor: Enter in qty → next line). */
  id?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const items = useAllItems().data ?? [];
  const selected = items.find((i) => i.id === value);
  const hits = useMemo(() => {
    const t = norm(q).split(/\s+/).filter(Boolean);
    return items
      .filter((it) => it.is_active)
      .filter((it) => t.every((x) => norm(`${it.name_he} ${it.sku} ${it.barcode ?? ''}`).includes(x)))
      .slice(0, 50);
  }, [q, items]);

  return (
    <P.Root open={open} onOpenChange={setOpen}>
      <P.Trigger asChild>
        <button
          type="button"
          id={id}
          autoFocus={autoFocus}
          // Selected: the name carries the item as shown (WCAG 2.5.3). Empty: the hint is drawn by CSS,
          // like an input placeholder, so it is not part of the name ("בחר מוצר").
          aria-label={selected ? `${label}: ${normalizeDims(selected.name_he)}` : `בחר ${label}`}
          className={cx(
            'flex h-10 w-full min-w-0 items-center gap-2 rounded-s border bg-paper px-3 text-start text-[14px] transition-colors hover:border-ink-2',
            invalid ? 'border-danger' : 'border-control',
          )}
        >
          <span
            data-placeholder={selected ? undefined : PLACEHOLDER}
            className={cx('min-w-0 flex-1 truncate', !selected && 'text-ink-3 before:content-[attr(data-placeholder)]')}
          >
            {selected && <BidiText text={selected.name_he} />}
          </span>
          <ChevronDown className="size-4 shrink-0 text-ink-2" aria-hidden />
        </button>
      </P.Trigger>
      <P.Portal>
        <P.Content
          align="start"
          sideOffset={4}
          className="anim-pop z-50 w-[min(560px,calc(100vw-24px))] overflow-hidden rounded-m border border-line bg-paper shadow-float"
        >
          <Command shouldFilter={false} loop>
            <Command.Input
              value={q}
              onValueChange={setQ}
              autoFocus
              // The search box picks a scanned barcode itself; the editor's page-wide scanner leaves it alone.
              data-scanner="own"
              placeholder="שם, מק״ט, ברקוד או מידה"
              className="h-11 w-full border-b border-line px-4 text-[14px] outline-none placeholder:text-ink-3"
              onKeyDown={(e) => {
                // A scanner types the barcode and presses Enter: pick the exact match.
                if (e.key === 'Enter' && /^\d{8,14}$/.test(q)) {
                  const exact = items.find((i) => i.barcode === q);
                  if (exact) {
                    e.preventDefault();
                    onChange(exact);
                    setOpen(false);
                    setQ('');
                  }
                }
              }}
            />
            <Command.List className="max-h-80 overflow-y-auto p-1">
              <Command.Empty className="px-3 py-4 text-[14px] text-ink-2">אין מוצר כזה. נסה מק״ט או מידה.</Command.Empty>
              {hits.map((it) => {
                const st = stockState(it);
                const taken = exclude?.includes(it.id) && it.id !== value;
                return (
                  <Command.Item
                    key={it.id}
                    value={it.id}
                    onSelect={() => {
                      onChange(it);
                      setOpen(false);
                      setQ('');
                    }}
                    className="flex min-h-11 cursor-pointer items-center gap-3 rounded-s px-3 py-1.5 text-[14px] data-[selected=true]:bg-mist"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">
                        <BidiText text={it.name_he} />
                      </span>
                      <span className="ltr tnum block text-[12px] text-ink-3">{it.sku}</span>
                    </span>
                    {taken && <span className="text-[12px] text-ink-3">כבר במסמך</span>}
                    <span
                      className={cx(
                        'tnum text-[12.5px] whitespace-nowrap',
                        st === 'out' ? 'text-danger' : st === 'low' ? 'text-signal' : 'text-ink-2',
                      )}
                    >
                      זמין {fmtQty(it.stat.available_display, it.display_uom_code, true)}
                    </span>
                  </Command.Item>
                );
              })}
            </Command.List>
          </Command>
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}
