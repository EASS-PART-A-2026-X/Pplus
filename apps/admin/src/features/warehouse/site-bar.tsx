import * as DM from '@radix-ui/react-dropdown-menu';
import { Copy, LayoutGrid, MoreHorizontal, Pencil, Plus, Square, Trash2, Warehouse } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ConfirmDialog, Modal } from '@/components/overlay';
import { Button, IconButton } from '@/components/ui';
import { cx } from '@/lib/cx';
import type { NewSiteKind } from './sites';

const row = 'flex h-10 cursor-pointer items-center gap-2 rounded-s px-3 text-[14px] text-ink outline-none data-[highlighted]:bg-mist data-[disabled]:cursor-default data-[disabled]:opacity-50';
const menu = 'anim-pop z-50 min-w-56 rounded-m border border-line bg-paper p-1 shadow-float';

/**
 * The warehouse switcher: one tab per warehouse, "כל המחסנים" for the combined view, a menu to add
 * a warehouse (sample template, empty floor, or a copy of this one) and one to rename or remove the
 * current warehouse. Switching is locked while a plan is being edited.
 */
export function SiteBar({
  sites,
  active,
  all,
  locked,
  onSwitch,
  onAll,
  onAdd,
  onRename,
  onRemove,
  flush = false,
}: {
  sites: { id: string; name: string }[];
  active: string;
  all: boolean;
  locked: boolean;
  onSwitch: (id: string) => void;
  onAll: () => void;
  onAdd: (kind: NewSiteKind) => void;
  onRename: (name: string) => boolean;
  onRemove: () => void;
  /** No bottom margin: the bar sits in a row with other things (the page header). */
  flush?: boolean;
}) {
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const current = sites.find((s) => s.id === active);
  const tab = (on: boolean) =>
    cx(
      'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-s px-3 text-[14px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50',
      on ? 'bg-bag-tint font-semibold text-bag' : 'text-ink-2 hover:bg-mist hover:text-ink',
    );
  // One quiet control: the warehouse tabs, then "add" and "more" as small icons after a hairline.
  const icon = 'disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent';
  return (
    <nav aria-label="מחסנים" className={cx(!flush && 'mb-3', 'flex max-w-full items-center gap-0.5 rounded-m border border-line bg-paper p-1')}>
      <div role="tablist" aria-label="בחירת מחסן" className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
        {sites.map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={!all && s.id === active}
            disabled={locked && s.id !== active}
            title={locked && s.id !== active ? 'שמרו או צאו מהעריכה כדי לעבור מחסן' : undefined}
            onClick={() => onSwitch(s.id)}
            className={tab(!all && s.id === active)}
          >
            <Warehouse className="size-4" aria-hidden />
            {s.name}
          </button>
        ))}
        {sites.length > 1 && (
          <button
            type="button"
            role="tab"
            aria-selected={all}
            disabled={locked}
            title={locked ? 'שמרו או צאו מהעריכה כדי לראות את כל המחסנים' : 'כל המחסנים זה לצד זה'}
            onClick={onAll}
            className={tab(all)}
          >
            <LayoutGrid className="size-4" aria-hidden />
            כל המחסנים
          </button>
        )}
      </div>
      <span className="mx-1 h-5 w-px shrink-0 bg-line" aria-hidden />

      <DM.Root dir="rtl">
        <DM.Trigger asChild>
          <IconButton label="מחסן חדש" size="s" className={icon} disabled={locked}>
            <Plus className="size-4" />
          </IconButton>
        </DM.Trigger>
        <DM.Portal>
          <DM.Content align="start" sideOffset={6} className={menu}>
            <DM.Item className={row} onSelect={() => onAdd('template')}>
              <LayoutGrid className="size-4 text-ink-2" aria-hidden />
              מרצפה לדוגמה
            </DM.Item>
            <DM.Item className={row} onSelect={() => onAdd('empty')}>
              <Square className="size-4 text-ink-2" aria-hidden />
              רצפה ריקה
            </DM.Item>
            <DM.Item className={row} disabled={all} onSelect={() => onAdd('copy')}>
              <Copy className="size-4 text-ink-2" aria-hidden />
              העתק של {current?.name ?? 'המחסן הזה'} (בלי מוצרים)
            </DM.Item>
          </DM.Content>
        </DM.Portal>
      </DM.Root>

      {!all && current && (
        <DM.Root dir="rtl">
          <DM.Trigger asChild>
            <IconButton label={`פעולות על ${current.name}`} size="s" className={icon} disabled={locked}>
              <MoreHorizontal className="size-4" />
            </IconButton>
          </DM.Trigger>
          <DM.Portal>
            <DM.Content align="start" sideOffset={6} className={menu}>
              <DM.Item className={row} onSelect={() => setRenaming(true)}>
                <Pencil className="size-4 text-ink-2" aria-hidden />
                שנה שם
              </DM.Item>
              <DM.Item className={cx(row, 'text-danger')} disabled={sites.length === 1} onSelect={() => setRemoving(true)}>
                <Trash2 className="size-4" aria-hidden />
                מחק את המחסן
              </DM.Item>
            </DM.Content>
          </DM.Portal>
        </DM.Root>
      )}

      {current && <RenameDialog open={renaming} onOpenChange={setRenaming} name={current.name} onRename={onRename} />}
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={`למחוק את "${current?.name ?? ''}"?`}
        body="תוכנית המחסן — מדפים, אזורים ושיבוץ מוצרים — תימחק מהמכשיר הזה. המלאי עצמו לא משתנה. אי אפשר לבטל."
        confirm="מחק מחסן"
        tone="danger"
        onConfirm={() => {
          setRemoving(false);
          onRemove();
        }}
      />
    </nav>
  );
}

function RenameDialog({
  open,
  onOpenChange,
  name,
  onRename,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  name: string;
  onRename: (name: string) => boolean;
}) {
  const [text, setText] = useState(name);
  useEffect(() => {
    if (open) setText(name);
  }, [open, name]);
  const submit = () => {
    if (onRename(text)) onOpenChange(false);
  };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="שם המחסן" width={420}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="flex flex-col gap-1.5 text-[13px] font-medium text-ink-2">
          שם
          <input
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={40}
            className="h-10 rounded-s border border-control bg-paper px-3 text-[15px] text-ink outline-none focus:border-ink-2"
          />
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="quiet" type="button" onClick={() => onOpenChange(false)}>
            ביטול
          </Button>
          <Button variant="primary" type="submit">
            שמור שם
          </Button>
        </div>
      </form>
    </Modal>
  );
}
