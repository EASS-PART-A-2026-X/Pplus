import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type Vehicle, type VehicleIn } from '@/api/client';
import { qk, useVehicles } from '@/api/hooks';
import { Drawer } from '@/components/overlay';
import { Button, Field, IconButton, Input, Skeleton } from '@/components/ui';
import { cx } from '@/lib/cx';
import { fmtNum } from '@/lib/format';
import { palletSpots, plateOk, type VehicleKind } from './load';
import { KIND_LABEL, kgText, Plate, toSpec, TruckGlyph } from './fleet-parts';

type Draft = { id: string | null; name: string; plate: string; kind: VehicleKind; payload: string; length: string; width: string; height: string; driver: string };

const blank = (kind: VehicleKind = 'medium'): Draft => ({
  id: null,
  name: '',
  plate: '',
  kind,
  payload: String(KIND_LABEL[kind].payload),
  length: String(KIND_LABEL[kind].length),
  width: String(KIND_LABEL[kind].width),
  height: String(KIND_LABEL[kind].height),
  driver: '',
});
const fromVehicle = (v: Vehicle): Draft => ({
  id: v.id,
  name: v.name,
  plate: v.plate,
  kind: v.kind,
  payload: String(Number(v.payload_kg)),
  length: String(Number(v.cargo_length_m)),
  width: String(Number(v.cargo_width_m)),
  height: String(Number(v.cargo_height_m)),
  driver: v.driver_name ?? '',
});

/** Keeps a run of digits and dashes left-to-right inside a Hebrew sentence. */
const ltr = (s: string) => `⁦${s}⁩`;

function check(d: Draft, others: Vehicle[]): Record<string, string> {
  const e: Record<string, string> = {};
  const n = (s: string) => Number(s.replace(',', '.'));
  if (!d.name.trim()) e.name = 'תן למשאית שם, למשל „משאית 2”.';
  if (!plateOk(d.plate)) e.plate = `מספר רישוי בפורמט ${ltr('12-345-67')} או ${ltr('123-45-678')}.`;
  else if (others.some((v) => v.plate === d.plate.trim() && v.id !== d.id)) e.plate = 'משאית עם המספר הזה כבר בצי.';
  if (!(n(d.payload) > 0 && n(d.payload) <= 40000)) e.payload = 'משקל בין 1 ל-40,000 ק״ג.';
  if (!(n(d.length) >= 1.5 && n(d.length) <= 13.6 && n(d.width) >= 1.2 && n(d.width) <= 2.6 && n(d.height) >= 1 && n(d.height) <= 3.2))
    e.dims = `אורך ${ltr('1.5–13.6')}, רוחב ${ltr('1.2–2.6')}, גובה ${ltr('1–3.2')} מטר.`;
  return e;
}

const dec = (s: string, places: number) => {
  const v = Number(s.replace(',', '.'));
  return Number.isFinite(v) ? String(Math.round(v * 10 ** places) / 10 ** places) : s;
};

/**
 * The fleet (backlog F1): the trucks that leave the warehouse, with the legal payload and the
 * inside size of the box. Opened from the shipment screen; a truck a shipment already names is
 * retired, not deleted.
 */
export function FleetDrawer({ open, onOpenChange, startNew }: { open: boolean; onOpenChange: (o: boolean) => void; startNew?: boolean }) {
  const qc = useQueryClient();
  const vehicles = useVehicles();
  const list = vehicles.data ?? [];
  const [draft, setDraft] = useState<Draft | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setDraft(startNew ? blank() : null);
      setErrors({});
      setConfirmDel(null);
    }
  }

  const refresh = () => qc.invalidateQueries({ queryKey: qk.vehicles });
  const save = useMutation({
    mutationFn: async (d: Draft) => {
      const body: Omit<VehicleIn, 'is_active'> = {
        name: d.name.trim(),
        plate: d.plate.trim(),
        kind: d.kind,
        payload_kg: dec(d.payload, 1),
        cargo_length_m: dec(d.length, 2),
        cargo_width_m: dec(d.width, 2),
        cargo_height_m: dec(d.height, 2),
        driver_name: d.driver.trim() || null,
      };
      if (d.id) return unwrap(api.PATCH('/api/v1/vehicles/{vehicle_id}', { params: { path: { vehicle_id: d.id } }, body }));
      return unwrap(api.POST('/api/v1/vehicles', { body: { ...body, is_active: true } }));
    },
    onSuccess: async (v) => {
      await refresh();
      toast.success(`${v.name} נשמרה בצי`);
      setDraft(null);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.problem?.errors?.some((x) => x.loc.includes('plate'))) setErrors({ plate: 'משאית עם המספר הזה כבר בצי.' });
      else toast.error(e instanceof ApiError ? e.userMessage : 'אין חיבור לשרת. נסה שוב.');
    },
  });
  const setActive = useMutation({
    mutationFn: (p: { id: string; active: boolean }) =>
      unwrap(api.PATCH('/api/v1/vehicles/{vehicle_id}', { params: { path: { vehicle_id: p.id } }, body: { is_active: p.active } })),
    onSuccess: async (v) => {
      await refresh();
      toast.success(v.is_active ? `${v.name} חזרה לשימוש` : `${v.name} יצאה משימוש`);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.userMessage : 'אין חיבור לשרת. נסה שוב.'),
  });
  const remove = useMutation({
    mutationFn: (id: string) => unwrap(api.DELETE('/api/v1/vehicles/{vehicle_id}', { params: { path: { vehicle_id: id } } })),
    onSuccess: async () => {
      await refresh();
      setConfirmDel(null);
      toast.success('המשאית נמחקה מהצי');
    },
    onError: (e, id) => {
      setConfirmDel(null);
      if (e instanceof ApiError && e.code === 'vehicle.in_use')
        toast.error('המשאית כבר רשומה במשלוחים, אז היא לא נמחקת. אפשר להוציא אותה משימוש.', {
          action: { label: 'הוצא משימוש', onClick: () => setActive.mutate({ id, active: false }) },
        });
      else toast.error(e instanceof ApiError ? e.userMessage : 'אין חיבור לשרת. נסה שוב.');
    },
  });

  const submit = () => {
    if (!draft) return;
    const e = check(draft, list);
    setErrors(e);
    if (Object.keys(e).length) {
      document.querySelector<HTMLElement>('[data-fleet-form] [aria-invalid="true"]')?.focus();
      return;
    }
    save.mutate(draft);
  };
  const set = (p: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...p } : d));
  const num = (s: string) => Number(s.replace(',', '.')) || 0;

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      width={560}
      title="צי המשאיות"
      subtitle="המשאיות שיוצאות מהמחסן. המשקל והמידות קובעים כמה אפשר להעמיס על כל אחת."
      footer={
        draft ? (
          <>
            <Button variant="primary" onClick={submit} loading={save.isPending}>
              {draft.id ? 'שמור שינויים' : 'הוסף לצי'}
            </Button>
            <Button variant="quiet" onClick={() => setDraft(null)}>
              ביטול
            </Button>
          </>
        ) : (
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setDraft(blank())}>
            משאית חדשה
          </Button>
        )
      }
    >
      {draft ? (
        <form
          data-fleet-form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <Field label="שם" htmlFor="v-name" error={errors.name} required>
              <Input id="v-name" value={draft.name} invalid={!!errors.name} onChange={(e) => set({ name: e.target.value })} placeholder="משאית 2" autoFocus />
            </Field>
            <Field label="מספר רישוי" htmlFor="v-plate" error={errors.plate} required>
              <Input id="v-plate" dir="ltr" className="tnum text-end" value={draft.plate} invalid={!!errors.plate} onChange={(e) => set({ plate: e.target.value.replace(/[^\d-]/g, '') })} placeholder="12-345-67" />
            </Field>
          </div>
          <fieldset>
            <legend className="mb-1.5 text-[13px] font-medium text-ink-2">סוג</legend>
            <div className="grid grid-cols-3 gap-2" role="radiogroup">
              {(Object.keys(KIND_LABEL) as VehicleKind[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={draft.kind === k}
                  onClick={() => set({ kind: k, payload: String(KIND_LABEL[k].payload), length: String(KIND_LABEL[k].length), width: String(KIND_LABEL[k].width), height: String(KIND_LABEL[k].height) })}
                  className={cx(
                    'flex flex-col items-center gap-1 rounded-m border px-2 py-2.5 text-[12.5px] text-ink-2 transition-colors',
                    draft.kind === k ? 'border-bag bg-bag-tint text-ink shadow-[inset_0_0_0_1px_var(--color-bag)]' : 'border-line hover:border-line-strong',
                  )}
                >
                  <TruckGlyph kind={k} width={46} className={draft.kind === k ? 'text-bag' : undefined} />
                  <span className="font-semibold text-ink">{KIND_LABEL[k].name}</span>
                  <span>{KIND_LABEL[k].sub}</span>
                </button>
              ))}
            </div>
          </fieldset>
          <Field label="משקל מטען מרבי (ק״ג)" htmlFor="v-payload" error={errors.payload} hint="לפי רישיון הרכב: המשקל הכולל המותר פחות המשקל העצמי." required>
            <Input id="v-payload" numeric value={draft.payload} invalid={!!errors.payload} onChange={(e) => set({ payload: e.target.value.replace(/[^\d.]/g, '') })} />
          </Field>
          <Field label="מידות הארגז מבפנים, במטרים: אורך, רוחב, גובה" error={errors.dims} required>
            <div className="grid grid-cols-3 gap-2">
              <Input numeric aria-label="אורך" value={draft.length} invalid={!!errors.dims} onChange={(e) => set({ length: e.target.value.replace(/[^\d.]/g, '') })} />
              <Input numeric aria-label="רוחב" value={draft.width} invalid={!!errors.dims} onChange={(e) => set({ width: e.target.value.replace(/[^\d.]/g, '') })} />
              <Input numeric aria-label="גובה" value={draft.height} invalid={!!errors.dims} onChange={(e) => set({ height: e.target.value.replace(/[^\d.]/g, '') })} />
            </div>
          </Field>
          <Field label="נהג קבוע (לא חובה)" htmlFor="v-driver">
            <Input id="v-driver" value={draft.driver} onChange={(e) => set({ driver: e.target.value })} />
          </Field>
          <div className="grid grid-cols-3 gap-2 rounded-m border border-line bg-mist/60 p-3 text-[12.5px] text-ink-3">
            <span>
              <b className="tnum block text-[16px] font-semibold text-ink">{(num(draft.length) * num(draft.width) * num(draft.height)).toFixed(1)} מ״ק</b>נפח
            </span>
            <span>
              <b className="tnum block text-[16px] font-semibold text-ink">{fmtNum(palletSpots(num(draft.length), num(draft.width)))}</b>משטחים על הרצפה
            </span>
            <span>
              <b className="tnum block text-[16px] font-semibold text-ink">{kgText(num(draft.payload))}</b>משקל מרבי
            </span>
          </div>
        </form>
      ) : vehicles.isPending ? (
        <div className="grid gap-3">
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
        </div>
      ) : list.length ? (
        <ul className="grid gap-2.5">
          {list.map((v) => {
            const s = toSpec(v);
            return (
              <li key={v.id} className={cx('grid grid-cols-[auto_1fr_auto] items-center gap-x-3.5 gap-y-1 rounded-m border border-line p-3.5', !v.is_active && 'opacity-60')}>
                <span className="row-span-2 grid h-12 w-24 place-items-center rounded-m bg-mist text-ink-2">
                  <TruckGlyph kind={v.kind} width={64} />
                </span>
                <span className="flex flex-wrap items-center gap-2 text-[15px] font-semibold">
                  {v.name} <Plate plate={v.plate} />
                  {!v.is_active && <span className="text-[12px] font-medium text-ink-3">לא בשימוש</span>}
                </span>
                <span className="row-span-2 flex gap-1">
                  {confirmDel === v.id ? (
                    <>
                      <Button size="s" variant="danger" loading={remove.isPending} onClick={() => remove.mutate(v.id)}>
                        למחוק
                      </Button>
                      <Button size="s" variant="quiet" onClick={() => setConfirmDel(null)}>
                        ביטול
                      </Button>
                    </>
                  ) : (
                    <>
                      <IconButton label={`ערוך את ${v.name}`} size="s" onClick={() => (setErrors({}), setDraft(fromVehicle(v)))}>
                        <Pencil className="size-4" />
                      </IconButton>
                      {v.is_active ? (
                        <IconButton label={`מחק את ${v.name}`} size="s" onClick={() => setConfirmDel(v.id)}>
                          <Trash2 className="size-4" />
                        </IconButton>
                      ) : (
                        <Button size="s" variant="quiet" onClick={() => setActive.mutate({ id: v.id, active: true })}>
                          החזר לשימוש
                        </Button>
                      )}
                    </>
                  )}
                </span>
                <span className="tnum flex flex-wrap gap-x-4 text-[12.5px] text-ink-3">
                  <span>
                    עד <b className="font-semibold text-ink">{kgText(s.payloadKg)}</b>
                  </span>
                  <span>
                    <b className="font-semibold text-ink">{fmtNum(v.pallet_spots)}</b> משטחים
                  </span>
                  <span>
                    ארגז <b className="font-semibold text-ink" dir="ltr">{`${s.length}×${s.width}×${s.height}`}</b> מ׳
                  </span>
                  {v.driver_name && (
                    <span>
                      נהג: <b className="font-semibold text-ink">{v.driver_name}</b>
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="rounded-m border border-dashed border-line p-6 text-center text-[14px] text-ink-2">
          עוד אין משאיות בצי. הוסף את הראשונה כדי לשבץ משאית לכל משלוח ולבדוק משקל ומקום.
        </div>
      )}
    </Drawer>
  );
}
