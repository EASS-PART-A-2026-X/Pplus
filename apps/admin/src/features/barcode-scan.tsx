import { ScanBarcode } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Modal, ModalClose } from '@/components/overlay';
import { Button, IconButton } from '@/components/ui';

/*
 * Camera barcode scan (ITM-7) through the browser's own `BarcodeDetector` (Chrome on Android,
 * Safari on macOS/iOS 17+, …). Where the API or a camera is missing the button is not rendered,
 * so a desktop without one never sees a dead control. No library, no network.
 */

type Detected = { rawValue: string };
type Detector = { detect: (source: CanvasImageSource) => Promise<Detected[]> };
type DetectorCtor = new (opts?: { formats?: string[] }) => Detector;

const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'];

export function canScanBarcodes(): boolean {
  return (
    typeof window !== 'undefined' &&
    'BarcodeDetector' in window &&
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  );
}

/** A camera icon button (for inside a search field) that opens the scanner and hands back the code. */
export function BarcodeScanButton({ onScan, className }: { onScan: (code: string) => void; className?: string }) {
  const [supported] = useState(canScanBarcodes);
  const [open, setOpen] = useState(false);
  if (!supported) return null;
  return (
    <>
      <IconButton label="סריקת ברקוד במצלמה" size="s" className={className} onClick={() => setOpen(true)}>
        <ScanBarcode className="size-4" aria-hidden />
      </IconButton>
      {open && (
        <BarcodeScanDialog
          onClose={() => setOpen(false)}
          onScan={(code) => {
            setOpen(false);
            onScan(code);
          }}
        />
      )}
    </>
  );
}

function BarcodeScanDialog({ onClose, onScan }: { onClose: () => void; onScan: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const done = useRef(onScan);
  done.current = onScan;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const Ctor = (window as unknown as { BarcodeDetector: DetectorCtor }).BarcodeDetector;
    let detector: Detector;
    try {
      detector = new Ctor({ formats: FORMATS });
    } catch {
      detector = new Ctor();
    }

    const tick = async () => {
      if (stopped) return;
      const v = video.current;
      try {
        if (v && v.readyState >= 2) {
          const [hit] = await detector.detect(v);
          if (hit?.rawValue && !stopped) {
            stopped = true;
            done.current(hit.rawValue.trim());
            return;
          }
        }
      } catch {
        /* a frame that could not be read; try the next one */
      }
      timer = setTimeout(tick, 200);
    };

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      .then(async (s) => {
        if (stopped) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        const v = video.current;
        if (v) {
          v.srcObject = s;
          await v.play().catch(() => undefined);
        }
        void tick();
      })
      .catch((e: unknown) => {
        const name = e instanceof DOMException ? e.name : '';
        setError(
          name === 'NotAllowedError'
            ? 'אין הרשאה למצלמה. אפשר אותה בהגדרות הדפדפן ונסה שוב.'
            : 'לא נמצאה מצלמה זמינה. אפשר להקליד את הברקוד בשדה החיפוש.',
        );
      });

    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title="סריקת ברקוד" width={440}>
      {error ? (
        <p role="alert" className="text-[14px] text-danger">
          {error}
        </p>
      ) : (
        <div className="relative overflow-hidden rounded-m bg-ink">
          <video ref={video} muted playsInline className="block aspect-[4/3] w-full object-cover" aria-label="תמונת המצלמה" />
          <span aria-hidden className="pointer-events-none absolute inset-x-8 top-1/2 h-0.5 -translate-y-1/2 bg-danger/80" />
        </div>
      )}
      <p className="mt-3 text-[13px] text-ink-2">כוון את המצלמה לברקוד. החיפוש יתמלא לבד ברגע שהברקוד ייקרא.</p>
      <div className="mt-4 flex justify-end">
        <ModalClose asChild>
          <Button variant="quiet">ביטול</Button>
        </ModalClose>
      </div>
    </Modal>
  );
}
