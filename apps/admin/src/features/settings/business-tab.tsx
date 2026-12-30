import { useQueryClient } from '@tanstack/react-query';
import { Building2, ImagePlus, Info, TriangleAlert } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { AutosaveStatusText } from '@/components/form-status';
import { Button, ErrorState, Field, Input, Skeleton } from '@/components/ui';
import { isValidIsraeliId, LOGO_MAX_BYTES, qkProfile, saveProfile, useBusinessDetails, useTenantProfile, writeBusinessLogo, type BusinessDetails } from '@/lib/business';
import { cx } from '@/lib/cx';
import { useAutosave } from '@/lib/forms';
import { TabHeader } from './shared';

/* ── Business details (SET-2): kept on this device until the API has a place for them ── */

export function BusinessTab() {
  const profile = useTenantProfile();
  const biz = useBusinessDetails();
  if (profile.error) return <ErrorState error={profile.error} onRetry={() => void profile.refetch()} />;
  if (!profile.data) return <Skeleton className="h-96" />;
  return <BusinessForm initial={biz} />;
}

/** Name, tax id and address autosave to `/tenant/profile` (shared); the logo stays in this browser. */
function BusinessForm({ initial }: { initial: BusinessDetails }) {
  const qc = useQueryClient();
  const [v, setV] = useState<BusinessDetails>(initial);
  const [taxTouched, setTaxTouched] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const taxOk = !v.tax_id.trim() || isValidIsraeliId(v.tax_id);
  const auto = useAutosave({
    value: v,
    delay: 600,
    enabled: taxOk,
    save: async (x) => {
      const saved = await saveProfile(x);
      qc.setQueryData(qkProfile, saved);
      writeBusinessLogo(x.logo);
    },
  });
  const set = (k: keyof BusinessDetails) => (e: { target: { value: string } }) => setV((p) => ({ ...p, [k]: e.target.value }));

  const pickLogo = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast.error('הקובץ אינו תמונה. בחרו PNG,‏ JPG,‏ SVG או WebP.');
      return;
    }
    if (file.size > LOGO_MAX_BYTES) {
      toast.error(`הלוגו גדול מדי (${Math.ceil(file.size / 1024)}KB). עד ${LOGO_MAX_BYTES / 1024}KB.`);
      return;
    }
    const r = new FileReader();
    r.onload = () => setV((p) => ({ ...p, logo: String(r.result) }));
    r.onerror = () => toast.error('לא הצלחנו לקרוא את הקובץ.');
    r.readAsDataURL(file);
  };

  const missing = [!v.name.trim() && 'שם', !v.tax_id.trim() && 'ח.פ.', !v.address.trim() && 'כתובת'].filter(Boolean);
  return (
    <div>
      <TabHeader
        title="פרטי העסק"
        text="מופיעים בראש כל תעודה שמודפסת מהמערכת, אצל כל המשתמשים."
        aside={
          /* Before the first edit the status line would be empty: say up front that there is no save button. */
          !auto.dirty && !auto.savedAt && auto.status !== 'saving' && auto.status !== 'error' ? (
            <span className="text-[13px] text-ink-3">השינויים נשמרים אוטומטית</span>
          ) : (
            <AutosaveStatusText auto={auto} />
          )
        }
      />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div className="space-y-5">
          <Field label="שם העסק" htmlFor="biz-name" hint="כפי שיופיע בראש תעודת משלוח והצעת מחיר.">
            <Input id="biz-name" value={v.name} onChange={set('name')} placeholder="פלסטיק פלוס בע״מ" autoComplete="organization" />
          </Field>
          <Field
            className="max-w-64"
            label="ח.פ. / עוסק מורשה"
            htmlFor="biz-tax"
            error={taxTouched && !taxOk ? 'המספר לא תקין: 9 ספרות עם ספרת ביקורת.' : null}
            hint="9 ספרות."
          >
            <Input
              id="biz-tax"
              numeric
              inputMode="numeric"
              value={v.tax_id}
              invalid={taxTouched && !taxOk}
              aria-describedby={taxTouched && !taxOk ? 'biz-tax-err' : undefined}
              onChange={(e) => setV((p) => ({ ...p, tax_id: e.target.value.replace(/[^\d-\s]/g, '') }))}
              onBlur={() => setTaxTouched(true)}
            />
          </Field>
          <Field label="כתובת" htmlFor="biz-address">
            <Input id="biz-address" value={v.address} onChange={set('address')} placeholder="רחוב, מספר, עיר" autoComplete="street-address" />
          </Field>
          <div id="biz-logo" className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium text-ink-2">לוגו</span>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex size-16 items-center justify-center overflow-hidden rounded-s border border-line bg-paper">
                {v.logo ? (
                  <img src={v.logo} alt="הלוגו של העסק" className="max-h-full max-w-full object-contain" />
                ) : (
                  <Building2 className="size-6 text-ink-3" aria-hidden />
                )}
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/svg+xml,image/webp"
                className="sr-only"
                aria-label="קובץ לוגו"
                tabIndex={-1}
                onChange={(e) => {
                  pickLogo(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <Button size="s" icon={<ImagePlus className="size-4" />} onClick={() => fileRef.current?.click()}>
                {v.logo ? 'החלף לוגו' : 'העלה לוגו'}
              </Button>
              {v.logo && (
                <Button size="s" variant="quiet" onClick={() => setV((p) => ({ ...p, logo: '' }))}>
                  הסר לוגו
                </Button>
              )}
            </div>
            <p className="text-[13px] text-ink-3">PNG,‏ JPG,‏ SVG או WebP, עד {LOGO_MAX_BYTES / 1024}KB.</p>
            {/* Only the logo stays on this device, so the note sits by the logo, in a quiet tone that keeps amber for real alerts. */}
            <p className="flex items-start gap-1.5 text-[12.5px] text-ink-3">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              הלוגו נשמר בדפדפן הזה בלבד ויופיע רק במסמכים שמודפסים ממנו. שאר הפרטים נשמרים בשרת לכל המשתמשים.
            </p>
          </div>
          {!taxOk && (
            <p role="status" className="flex items-center gap-1.5 text-[13px] text-danger">
              <TriangleAlert className="size-4 shrink-0" aria-hidden />
              לא נשמר עד שמספר ח.פ. יהיה תקין.
            </p>
          )}
        </div>

        {/* A miniature of the printed page: what is missing shows as a dashed gap where it will go. */}
        <aside aria-label="תצוגה מקדימה של ראש מסמך" className="self-start lg:sticky lg:top-20">
          <div className="mb-2 text-[12.5px] font-medium text-ink-2">כך זה ייראה בראש מסמך</div>
          <div className="rounded-m border border-line bg-paper p-4 shadow-sm">
            <div className="flex items-start gap-3 border-b-2 border-ink pb-3">
              {v.logo && <img src={v.logo} alt="" className="size-12 shrink-0 object-contain" />}
              <div className="min-w-0 space-y-0.5 text-[13px] leading-relaxed">
                <div className={cx('text-[15px] font-semibold', v.name.trim() ? 'text-ink' : 'text-ink-3')}>{v.name.trim() || 'שם העסק'}</div>
                {v.tax_id.trim() ? (
                  <div className="text-ink-2">
                    ח.פ. <span className="tnum" dir="ltr">{v.tax_id.trim()}</span>
                  </div>
                ) : (
                  <div className="w-fit rounded-s border border-dashed border-line-strong px-1.5 text-[12px] text-ink-3">ח.פ.</div>
                )}
                {v.address.trim() ? (
                  <div className="text-ink-2">{v.address.trim()}</div>
                ) : (
                  <div className="w-fit rounded-s border border-dashed border-line-strong px-1.5 text-[12px] text-ink-3">כתובת</div>
                )}
              </div>
            </div>
            <div aria-hidden className="mt-3 space-y-1.5">
              <div className="h-1.5 w-2/3 rounded-full bg-mist" />
              <div className="h-1.5 w-1/2 rounded-full bg-mist" />
            </div>
          </div>
          {missing.length > 0 && (
            <p className="mt-2 text-[12.5px] text-signal">חסר בראש המסמך: {missing.join(', ')}.</p>
          )}
        </aside>
      </div>
    </div>
  );
}
