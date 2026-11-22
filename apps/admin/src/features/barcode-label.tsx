import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import type { ItemFull } from '@/api/client';
import { ItemSpecLine, shortName } from '@/features/explain';
import { code128Widths } from '@/lib/code128';

/* Barcode label (ITEM-4): a 60 × 40 mm sticker. It is mounted in <body> only while printing;
   the print stylesheet below hides everything else and sets the page size, then it goes away. */

const PRINT_CSS = `
@media screen { .pplus-label-sheet { display: none !important; } }
@media print {
  @page { size: 60mm 40mm; margin: 0; }
  html, body { background: #fff !important; }
  body > *:not(.pplus-label-sheet) { display: none !important; }
  .pplus-label-sheet { display: flex !important; }
}`;

/** Bars as one SVG path: one module = 1 unit wide, quiet zone of 10 modules each side. */
export function BarcodeSvg({ value, height = 40, className }: { value: string; height?: number; className?: string }) {
  const widths = code128Widths(value);
  if (!widths) return null;
  const quiet = 10;
  const total = widths.reduce((a, b) => a + b, 0) + quiet * 2;
  let x = quiet;
  let d = '';
  widths.forEach((w, i) => {
    if (i % 2 === 0) d += `M${x},0h${w}v${height}h-${w}z`;
    x += w;
  });
  return (
    <svg
      viewBox={`0 0 ${total} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`ברקוד ${value}`}
      data-barcode={value}
      className={className}
    >
      <path d={d} fill="#000" shapeRendering="crispEdges" />
    </svg>
  );
}

export function BarcodeLabelPrint({ item, onDone }: { item: ItemFull; onDone: () => void }) {
  const code = item.barcode || item.sku;
  useEffect(() => {
    const done = () => onDone();
    window.addEventListener('afterprint', done);
    // Let the label mount before the print dialog snapshots the page.
    const t = window.setTimeout(() => window.print(), 50);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('afterprint', done);
    };
  }, [onDone]);

  return createPortal(
    <div
      className="pplus-label-sheet"
      role="region"
      aria-label="מדבקת ברקוד להדפסה"
      dir="rtl"
      style={{
        width: '60mm',
        height: '40mm',
        padding: '2.5mm 3mm',
        boxSizing: 'border-box',
        flexDirection: 'column',
        justifyContent: 'space-between',
        fontFamily: 'inherit',
        color: '#000',
      }}
    >
      <style>{PRINT_CSS}</style>
      <div style={{ fontSize: '9pt', fontWeight: 600, lineHeight: 1.2, overflow: 'hidden', maxHeight: '2.4em' }}>
        {shortName(item.name_he)}
      </div>
      <div style={{ fontSize: '7pt', lineHeight: 1.2 }}>
        <ItemSpecLine item={item} />
      </div>
      <BarcodeSvg value={code} height={40} className="block h-[14mm] w-full" />
      <div dir="ltr" style={{ display: 'flex', justifyContent: 'space-between', fontSize: '7.5pt', letterSpacing: '0.04em' }}>
        <span>{code}</span>
        {item.barcode && <span>{item.sku}</span>}
      </div>
    </div>,
    document.body,
  );
}
