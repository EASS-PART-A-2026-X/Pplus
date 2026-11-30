import { useQueries } from '@tanstack/react-query';
import { Copy, ScanBarcode, TrendingDown, TrendingUp, TriangleAlert } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { api, unwrap, type Doc, type DocKind, type Item } from '@/api/client';
import { qk, useShape } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { Modal } from '@/components/overlay';
import { Button, Field, Input } from '@/components/ui';
import { BarcodeScanButton } from '@/features/barcode-scan';
import { crossing, round } from '@/features/doc-summary';
import { useBusinessDetails } from '@/lib/business';
import { cx } from '@/lib/cx';
import { fmtDate, fmtDateTime, fmtDay, fmtNum, linesText, num, unitName } from '@/lib/format';
import { DOC_KIND, DOC_STATUS, PROFILE } from '@/lib/labels';
import type { Line, LineEffect } from './lines';
import { useDocList } from './shared';

/* ── EDT-4: start from the partner's last posted document ─────────────── */

/**
 * "הקבלה האחרונה מפלסטופק (26.10, 12 שורות) · העתק שורות". Reversals and reversed documents are
 * skipped — copying those would repeat a mistake.
 */
export function LastDocCard({
  kind,
  partnerId,
  partnerName,
  onCopy,
}: {
  kind: DocKind;
  partnerId: string;
  partnerName: string;
  onCopy: (doc: Doc) => void;
}) {
  const list = useDocList({ kind, partner_id: partnerId, status: 'posted', limit: 5 });
  const ids = (list.data?.pages[0]?.items ?? []).slice(0, 3).map((d) => d.id);
  const details = useQueries({
    queries: ids.map((id) => ({
      queryKey: qk.doc(id),
      staleTime: 60_000,
      queryFn: () => unwrap(api.GET('/api/v1/documents/{document_id}', { params: { path: { document_id: id } } })) as Promise<Doc>,
    })),
  });
  const last = details.map((q) => q.data).find((d) => d && d.source !== 'reversal' && !d.reversed_by_document_id && d.lines.length);
  if (!last) return null;
  const what = kind === 'receipt' ? `הקבלה האחרונה מ${partnerName}` : `המשלוח האחרון ל${partnerName}`;
  return (
    <section
      aria-label="התחלה מהירה"
      className="no-print mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-m border border-bag/30 bg-bag-tint/50 px-4 py-3"
    >
      <p className="min-w-0 flex-1 text-[14px] text-ink">
        {what}{' '}
        <span className="tnum text-ink-2">
          ({fmtDay(last.occurred_at)}, {linesText(last.lines.length)})
        </span>
        {last.display_number && <span className="ltr tnum ms-2 text-[12.5px] text-ink-3">{last.display_number}</span>}
      </p>
      <Button size="s" icon={<Copy className="size-4" />} onClick={() => onCopy(last)}>
        {kind === 'receipt' ? 'העתק שורות' : 'הזמנה חוזרת'}
      </Button>
    </section>
  );
}

/* ── EDT-6: the phone's big scan button opens this ────────────────────── */

export function ScanDialog({ open, onOpenChange, onScan }: { open: boolean; onOpenChange: (o: boolean) => void; onScan: (code: string) => Promise<string | null> }) {
  const [code, setCode] = useState('');
  const [last, setLast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (scanned?: string) => {
    const v = (scanned ?? code).trim();
    if (!v || busy) return;
    setBusy(true);
    setLast(await onScan(v));
    setBusy(false);
    setCode('');
  };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="סריקת ברקוד" width={420}>
      <Field label="ברקוד" htmlFor="scan-code" hint="סרוק עם הסורק או במצלמה, או הקלד את המספר ולחץ Enter. אפשר לסרוק כמה מוצרים ברצף.">
        <div className="relative">
          <Input
            id="scan-code"
            data-scanner="own"
            dir="ltr"
            inputMode="numeric"
            autoComplete="off"
            enterKeyHint="done"
            className="tnum h-12 ps-12 text-[18px]" // dir=ltr: start is the left, where the camera button sits (the RTL end)
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void submit();
              }
            }}
          />
          {/* The phone's camera, where the browser can read barcodes (BarcodeDetector); hidden otherwise. */}
          <BarcodeScanButton className="absolute end-1.5 top-1/2 -translate-y-1/2" onScan={(c) => void submit(c)} />
        </div>
      </Field>
      <p className="mt-2 min-h-5 text-[13.5px] text-ink-2" aria-live="polite">
        {last}
      </p>
      <div className="mt-4 flex flex-row-reverse gap-2">
        <Button variant="primary" onClick={() => void submit()} loading={busy} disabled={!code.trim()}>
          הוסף
        </Button>
        <Button variant="quiet" onClick={() => onOpenChange(false)}>
          סיום
        </Button>
      </div>
    </Modal>
  );
}

export function ScanButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="no-print mb-4 flex h-14 w-full items-center justify-center gap-2 rounded-m border-2 border-dashed border-bag/50 bg-bag-tint/40 px-2 text-[15px] font-semibold md:gap-3 md:text-[16px] text-bag active:bg-bag-tint md:hidden"
    >
      <ScanBarcode className="size-6" aria-hidden />
      סרוק ברקוד
    </button>
  );
}

/** A short beep and a buzz for a scan (best effort; silent where the browser refuses). */
export function scanFeedback(ok: boolean) {
  try {
    navigator.vibrate?.(ok ? 30 : [40, 60, 40]);
  } catch {
    /* no vibration */
  }
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = ok ? 1320 : 220;
    gain.gain.value = 0.04;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (ok ? 0.06 : 0.18));
    osc.onended = () => void ctx.close();
  } catch {
    /* no audio */
  }
}

/* ── EDT-5: what posting will do, per item ────────────────────────────── */

export function PostImpact({
  kind,
  lines,
  effects,
  items,
}: {
  kind: DocKind;
  lines: Line[];
  effects: Record<string, LineEffect>;
  items: Item[];
}) {
  const rows = lines.map((l) => ({ l, eff: effects[l.key], it: items.find((x) => x.id === l.item_id) }));
  const drops = rows.filter((r) => r.eff && crossing(r.eff) === 'down').length;
  const sign = (l: Line) => (kind === 'transfer' ? '' : kind === 'shipment' ? '−' : kind === 'adjustment' && l.sign < 0 ? '−' : '+');
  return (
    <>
      {drops > 0 && kind !== 'receipt' && (
        <p role="alert" className="mt-3 flex items-center gap-2 rounded-s bg-signal-tint px-3 py-2 text-[13.5px] font-medium text-signal">
          <TrendingDown className="size-4 shrink-0" aria-hidden />
          {drops === 1 ? 'מוצר אחד יירד' : `${drops} מוצרים יירדו`} מתחת לנקודת ההזמנה.
        </p>
      )}
      <ul className="my-3 max-h-[42vh] divide-y divide-line overflow-y-auto rounded-s border border-line" aria-label="השפעה על המלאי">
        {rows.map(({ l, eff, it }) => {
          const cross = eff ? crossing(eff) : null;
          return (
            <li key={l.key} className="px-3 py-2 text-[14px] text-ink">
              <div className="flex justify-between gap-4">
                <span className="truncate">{it ? <BidiText text={it.name_he.split(',')[0]!} /> : ''}</span>
                <span className="tnum font-medium whitespace-nowrap">
                  <span dir="ltr">
                    {sign(l)}
                    {fmtNum(l.qty)}
                  </span>{' '}
                  {unitName(l.uom_code, num(l.qty), true)}
                </span>
              </div>
              {eff?.itemId && (
                <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-[12.5px] text-ink-2">
                  <span>יתרה</span>
                  <span className="tnum">{fmtNum(round(eff.before))}</span>
                  <span aria-hidden>←</span>
                  <span className={cx('tnum font-semibold', eff.negative ? 'text-danger' : 'text-ink')} dir="ltr">
                    {fmtNum(round(eff.after))}
                  </span>
                  <span>{unitName(eff.unit, eff.after, true)}</span>
                  {cross === 'negative' ? (
                    <Note tone="danger" icon={<TriangleAlert />}>
                      יתרה שלילית
                    </Note>
                  ) : cross === 'down' ? (
                    <Note tone="signal" icon={<TrendingDown />}>
                      יירד מתחת לנקודת ההזמנה ({fmtNum(round(eff.reorder))})
                    </Note>
                  ) : cross === 'up' ? (
                    <Note tone="bag" icon={<TrendingUp />}>
                      יחזור מעל נקודת ההזמנה
                    </Note>
                  ) : null}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function Note({ tone, icon, children }: { tone: 'danger' | 'signal' | 'bag'; icon: ReactNode; children: ReactNode }) {
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 font-medium [&_svg]:size-3.5',
        tone === 'danger' ? 'text-danger' : tone === 'signal' ? 'text-signal' : 'text-bag',
      )}
    >
      {icon}
      {children}
    </span>
  );
}

/* ── EDT-7: a clean A4 print of the document ──────────────────────────── */

/**
 * Rendered straight into <body> (outside the app shell) and shown only in print, where every other
 * child of <body> is hidden (documents.css). The tenant's name is not in the API yet
 * (`/tenant/shape` has no name), so the header uses the business details saved in Settings on
 * this device (`useBusinessDetails`) and falls back to the product name and the plan.
 */
export function PrintSheet({
  doc,
  partner,
  partnerLabel,
  reason,
  items,
}: {
  doc: Doc;
  partner: { name: string; phone?: string | null } | null;
  partnerLabel: string;
  reason: string | null;
  items: Map<string, Item>;
}) {
  const shape = useShape().data;
  const biz = useBusinessDetails();
  // Mounted only while printing (window.print() and Ctrl+P both fire beforeprint), so the page
  // itself never carries a second copy of the lines.
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    const on = () => flushSync(() => setPrinting(true));
    const off = () => setPrinting(false);
    window.addEventListener('beforeprint', on);
    window.addEventListener('afterprint', off);
    return () => {
      window.removeEventListener('beforeprint', on);
      window.removeEventListener('afterprint', off);
    };
  }, []);
  const meta = DOC_KIND[doc.kind];
  const business = biz.name.trim() || (shape ? `Pplus · ${PROFILE[shape.profile].name}` : 'Pplus');
  const title = doc.display_number ? `${meta.one} ${doc.display_number}` : `טיוטת ${meta.one}`;
  if (!printing || typeof document === 'undefined') return null;
  return createPortal(
    <div className="doc-sheet" dir="rtl" lang="he" aria-hidden>
      <header className="doc-sheet-head">
        <div className="doc-sheet-brand">
          {biz.logo && <img className="doc-sheet-logo" src={biz.logo} alt="" />}
          <div>
            <div className="doc-sheet-business">{business}</div>
            {(biz.tax_id || biz.address) && (
              <div className="doc-sheet-business-meta">
                {biz.tax_id && (
                  <span>
                    ח.פ./ע.מ. <span dir="ltr">{biz.tax_id}</span>
                  </span>
                )}
                {biz.tax_id && biz.address && ' · '}
                {biz.address}
              </div>
            )}
            <h1>{title}</h1>
            {doc.status !== 'posted' && <div className="doc-sheet-status">{DOC_STATUS[doc.status]}</div>}
          </div>
        </div>
        <dl>
          <dt>תאריך</dt>
          <dd>{fmtDate(doc.occurred_at)}</dd>
          {doc.posted_at && (
            <>
              <dt>נרשם</dt>
              <dd>{fmtDateTime(doc.posted_at)}</dd>
            </>
          )}
          {doc.external_ref && (
            <>
              <dt>{doc.kind === 'receipt' ? 'תעודת משלוח' : 'הזמנת לקוח'}</dt>
              <dd dir="ltr">{doc.external_ref}</dd>
            </>
          )}
        </dl>
      </header>
      {(partner || reason) && (
        <section className="doc-sheet-party">
          <div className="doc-sheet-label">{partnerLabel}</div>
          <div className="doc-sheet-name">{partner?.name ?? reason}</div>
          {partner?.phone && <div dir="ltr">{partner.phone}</div>}
        </section>
      )}
      <table className="doc-sheet-lines">
        <thead>
          <tr>
            <th>#</th>
            <th>מוצר</th>
            <th>מק״ט</th>
            <th className="num">כמות</th>
            <th>יחידה</th>
          </tr>
        </thead>
        <tbody>
          {doc.lines.map((l, i) => {
            const it = items.get(l.item_id);
            return (
              <tr key={l.id}>
                <td>{i + 1}</td>
                <td>
                  {it ? <BidiText text={it.name_he} /> : ''}
                  {l.note && <div className="doc-sheet-note">{l.note}</div>}
                </td>
                <td dir="ltr">{it?.sku}</td>
                <td className="num" dir="ltr">
                  {doc.kind === 'adjustment' && l.qty.startsWith('-') ? '−' : ''}
                  {fmtNum(l.qty.replace(/^-/, ''))}
                </td>
                <td>{unitName(l.uom_code, num(l.qty))}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {doc.notes && (
        <p className="doc-sheet-notes">
          <strong>הערות: </strong>
          {doc.notes}
        </p>
      )}
      <footer className="doc-sheet-sign">
        <div>
          <span>שם {doc.kind === 'shipment' ? 'המקבל' : 'המוסר'}</span>
        </div>
        <div>
          <span>חתימה</span>
        </div>
        <div>
          <span>תאריך</span>
        </div>
      </footer>
      <div className="doc-sheet-foot">
        {title} · {linesText(doc.lines.length)} · {business}
      </div>
    </div>,
    document.body,
  );
}
