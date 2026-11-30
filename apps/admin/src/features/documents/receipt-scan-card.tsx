import { useMutation } from '@tanstack/react-query';
import { Camera, LoaderCircle } from 'lucide-react';
import { useRef } from 'react';
import { toast } from 'sonner';
import { ApiError, type Item, type Supplier } from '@/api/client';
import { matchScan, scanReceiptImage, type ScanOutcome } from './receipt-scan';

/** Why a scan failed, in words that say what to do (00 §8). */
export function scanErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 503) return 'סריקת הקבלה לא זמינה כרגע. אפשר למלא את הטופס ידנית.';
    if (e.status === 400) return 'הקובץ אינו תמונה תקינה או שהוא גדול מדי. נסה צילום אחר.';
    if (e.status === 422) return 'לא הצלחתי לקרוא את התעודה. צלם שוב, ישר ובאור טוב.';
    return e.userMessage;
  }
  return 'אין חיבור לשרת. נסה שוב.';
}

/** "Scan a delivery note": pick or photograph it; the supplier, reference and lines fill in for review. */
export function ReceiptScanCard({
  items,
  suppliers,
  onResult,
}: {
  items: Item[];
  suppliers: Supplier[];
  onResult: (o: ScanOutcome) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const scan = useMutation({
    mutationFn: (file: File) => scanReceiptImage(file),
    onSuccess: (data) => {
      const o = matchScan(data, items, suppliers);
      if (!o.rows.length && !o.partner && !o.externalRef) {
        toast.error('לא נמצא בתעודה דבר שאפשר להתאים. מלא את הטופס ידנית או צלם שוב.');
        return;
      }
      onResult(o);
      const bits = [`${o.rows.length} שורות מולאו`];
      if (o.unmatched.length) bits.push(`${o.unmatched.length} לא זוהו (נוספו להערות)`);
      toast.success(`הסריקה הסתיימה: ${bits.join(', ')}. בדוק את הנתונים לפני השמירה.`);
    },
    onError: (e) => toast.error(scanErrorText(e)),
  });
  return (
    <div className="no-print mb-4">
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        capture="environment"
        hidden
        data-testid="receipt-scan-input"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) scan.mutate(f);
        }}
      />
      <button
        type="button"
        disabled={scan.isPending}
        onClick={() => input.current?.click()}
        className="flex h-14 w-full items-center justify-center gap-2 rounded-m border-2 border-dashed border-bag/50 bg-bag-tint/40 px-2 text-[15px] font-semibold md:gap-3 md:text-[16px] text-bag active:bg-bag-tint disabled:opacity-70"
      >
        {scan.isPending ? <LoaderCircle className="size-6 animate-spin" aria-hidden /> : <Camera className="size-6" aria-hidden />}
        {scan.isPending ? 'קורא את התעודה…' : 'סרוק תעודת משלוח'}
      </button>
    </div>
  );
}
