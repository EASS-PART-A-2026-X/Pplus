import * as P from '@radix-ui/react-popover';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Boxes } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type ItemFull } from '@/api/client';
import { qk } from '@/api/hooks';
import { Button, IconButton, Input } from '@/components/ui';
import { numberError } from '@/features/inline-edit';
import { num, unitName } from '@/lib/format';
import { toastUndo } from '@/lib/undo';

/** Sets how many of the parent unit one `code` holds (carton → units, pallet → cartons), against the item's latest version. */
export async function putUnitFactor(qc: QueryClient, item: ItemFull, code: string, factor: string) {
  const cur = qc.getQueryData<ItemFull>(qk.item(item.id)) ?? item;
  await unwrap(
    api.PUT('/api/v1/items/{item_id}/units', {
      params: { path: { item_id: item.id } },
      body: {
        version: cur.version,
        units: cur.units.map((u) => ({
          uom_code: u.uom_code,
          parent_uom_code: u.parent_uom_code,
          factor_to_parent: u.parent_uom_code ? (u.uom_code === code ? factor : u.factor_to_parent) : null,
          rounding: u.rounding,
        })),
      } as never,
    }),
  );
  // The new version comes with the item; wait for it so a following edit or undo sends it.
  await qc.invalidateQueries({ queryKey: qk.item(item.id) });
  void qc.invalidateQueries({ queryKey: qk.items });
}

const msg = (e: unknown) => (e instanceof ApiError ? e.userMessage : 'השמירה נכשלה. בדקו את החיבור ונסו שוב.');

/**
 * On a goods-in or goods-out line: the supplier changed how the product is packed, so fix the packing here
 * (units per carton, cartons per pallet) instead of leaving the document to go to the item page.
 */
export function UnitFactorsButton({ item, n }: { item: ItemFull; n: number }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const chain = [...item.units].filter((u) => u.parent_uom_code).sort((a, b) => num(b.factor_to_base) - num(a.factor_to_base));
  if (!chain.length) return null;

  const valueOf = (code: string, was: unknown) => draft[code] ?? String(was ?? '');
  const errors = Object.fromEntries(chain.map((u) => [u.uom_code, numberError(valueOf(u.uom_code, u.factor_to_parent), { required: true, positive: true })]));
  const changed = chain.filter((u) => valueOf(u.uom_code, u.factor_to_parent).trim() !== String(u.factor_to_parent ?? ''));
  const valid = changed.length > 0 && changed.every((u) => !errors[u.uom_code]);

  const save = async () => {
    setBusy(true);
    const done: { code: string; old: string }[] = [];
    try {
      for (const u of changed) {
        await putUnitFactor(qc, item, u.uom_code, valueOf(u.uom_code, u.factor_to_parent).trim());
        done.push({ code: u.uom_code, old: String(u.factor_to_parent ?? '') });
      }
    } catch (e) {
      toast.error(msg(e));
      setBusy(false);
      return;
    }
    setBusy(false);
    setOpen(false);
    setDraft({});
    toastUndo({
      message: 'פריסת המוצר עודכנה',
      description: 'ישפיע על מסמכים חדשים; תנועות שנרשמו לא משתנות.',
      undoneMessage: 'השינוי בוטל',
      undo: async () => {
        for (const d of [...done].reverse()) await putUnitFactor(qc, item, d.code, d.old);
      },
    });
  };

  return (
    <P.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setDraft({});
      }}
    >
      <P.Trigger asChild>
        <IconButton label={`ערוך פריסת מוצר בשורה ${n}`} size="s" type="button">
          <Boxes className="size-4" aria-hidden />
        </IconButton>
      </P.Trigger>
      <P.Portal>
        <P.Content align="start" sideOffset={4} className="anim-pop z-50 w-[min(340px,calc(100vw-24px))] rounded-m border border-line bg-paper p-4 shadow-float">
          <h3 className="text-[14px] font-semibold">פריסת המוצר</h3>
          <p className="mb-3 mt-1 text-[12.5px] text-ink-2">הספק שינה את האריזה? עדכנו כאן כמה יחידות יש בכל אריזה, לפני שרושמים את הקבלה.</p>
          <div className="space-y-2">
            {chain.map((u) => (
              <div key={u.uom_code}>
                <label className="flex items-center gap-2 text-[13.5px]">
                  <span className="shrink-0">1 {unitName(u.uom_code, 1)} =</span>
                  <Input
                    numeric
                    aria-label={`כמה ${unitName(u.parent_uom_code!)} ב${unitName(u.uom_code, 1)}`}
                    value={valueOf(u.uom_code, u.factor_to_parent)}
                    invalid={!!errors[u.uom_code]}
                    onChange={(e) => setDraft({ ...draft, [u.uom_code]: e.target.value.replace(/[^\d.]/g, '') })}
                    className="w-24"
                  />
                  <span className="shrink-0">{unitName(u.parent_uom_code!)}</span>
                </label>
                {errors[u.uom_code] && <p className="mt-1 text-[12px] text-danger">{errors[u.uom_code]}</p>}
              </div>
            ))}
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <Button type="button" onClick={() => setOpen(false)}>
              ביטול
            </Button>
            <Button type="button" variant="primary" disabled={!valid || busy} onClick={() => void save()}>
              שמור
            </Button>
          </div>
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}
