import { useEffect } from 'react';
import { ScanDetector } from './logic';

type Field = HTMLInputElement | HTMLTextAreaElement;

/**
 * Page-wide barcode scanner: a fast burst of keys ending in Enter, wherever the focus is (EDT-1).
 * Keys typed by the scanner into a field are undone through `restoreField` (so React state stays the
 * source of truth). Inputs marked `data-scanner="own"` and open dialogs handle scans themselves.
 */
export function usePageScanner({ enabled, onScan, restoreField }: { enabled: boolean; onScan: (code: string) => unknown; restoreField: (el: Field, value: string) => void }) {
  useEffect(() => {
    if (!enabled) return;
    const det = new ScanDetector();
    let snap: { el: Field; value: string } | null = null;
    const on = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return det.reset();
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('[data-scanner="own"]') || document.querySelector('[role="dialog"]')) return det.reset();
      const now = e.timeStamp || performance.now();
      if (e.key.length === 1 && det.isBurstStart(now)) snap = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement ? { el: t, value: t.value } : null;
      const code = det.key(e.key, now);
      if (!code) return;
      e.preventDefault();
      e.stopPropagation();
      // The scanner typed into a field: put the field back as it was.
      if (snap && snap.el.value !== snap.value) restoreField(snap.el, snap.value);
      snap = null;
      void onScan(code);
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [enabled, onScan, restoreField]);
}
