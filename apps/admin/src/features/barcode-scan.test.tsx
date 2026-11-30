import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BarcodeScanButton, canScanBarcodes } from './barcode-scan';

type Detect = (src: unknown) => Promise<{ rawValue: string }[]>;

function setCamera(opts: { detector?: boolean; getUserMedia?: 'ok' | 'denied' | 'missing' | 'nocam' }) {
  const stop = vi.fn();
  const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
  const gum = vi.fn(async () => {
    if (opts.getUserMedia === 'denied') throw new DOMException('no', 'NotAllowedError');
    if (opts.getUserMedia === 'nocam') throw new DOMException('none', 'NotFoundError');
    return stream;
  });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: opts.getUserMedia === 'missing' ? {} : { getUserMedia: gum },
  });
  if (opts.detector === false) {
    delete (window as unknown as Record<string, unknown>).BarcodeDetector;
  } else {
    (window as unknown as Record<string, unknown>).BarcodeDetector = class {
      constructor(public opts?: unknown) {
        void opts;
      }
      detect: Detect = vi.fn(async () => []);
    };
  }
  return { stop, gum };
}

beforeEach(() => {
  setCamera({});
  // jsdom does not implement media playback; the scanner awaits play().
  HTMLMediaElement.prototype.play = vi.fn(async () => {});
});
afterEach(() => {
  delete (window as unknown as Record<string, unknown>).BarcodeDetector;
  vi.useRealTimers();
});

describe('canScanBarcodes', () => {
  it('needs both the browser detector and a camera', () => {
    setCamera({});
    expect(canScanBarcodes()).toBe(true);
    setCamera({ detector: false });
    expect(canScanBarcodes()).toBe(false);
    setCamera({ getUserMedia: 'missing' });
    expect(canScanBarcodes()).toBe(false);
  });
});

describe('BarcodeScanButton', () => {
  it('is not rendered when the device cannot scan, so there is no dead control', () => {
    setCamera({ detector: false });
    const { container } = render(<BarcodeScanButton onScan={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('opens the scanner and shows the camera feed', async () => {
    setCamera({});
    render(<BarcodeScanButton onScan={() => {}} className="extra" />);
    await userEvent.click(screen.getByRole('button', { name: 'סריקת ברקוד במצלמה' }));
    expect(await screen.findByRole('dialog', { name: 'סריקת ברקוד' })).toBeInTheDocument();
    expect(screen.getByLabelText('תמונת המצלמה')).toBeInTheDocument();
  });

  it('a detected code is handed back once, closes the scanner and stops the camera', async () => {
    const { stop } = setCamera({});
    const onScan = vi.fn();
    class Detector {
      detect = vi.fn(async () => [{ rawValue: ' 7290000011111 ' }]);
    }
    (window as unknown as Record<string, unknown>).BarcodeDetector = Detector;
    render(<BarcodeScanButton onScan={onScan} />);
    await userEvent.click(screen.getByRole('button', { name: 'סריקת ברקוד במצלמה' }));
    const video = screen.getByLabelText('תמונת המצלמה') as HTMLVideoElement;
    Object.defineProperty(video, 'readyState', { configurable: true, value: 4 });
    await waitFor(() => expect(onScan).toHaveBeenCalledWith('7290000011111'));
    expect(onScan).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(stop).toHaveBeenCalled();
  });

  it('a denied camera permission explains how to allow it', async () => {
    setCamera({ getUserMedia: 'denied' });
    render(<BarcodeScanButton onScan={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'סריקת ברקוד במצלמה' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('אין הרשאה למצלמה');
  });

  it('no camera at all suggests typing the barcode', async () => {
    setCamera({ getUserMedia: 'nocam' });
    render(<BarcodeScanButton onScan={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'סריקת ברקוד במצלמה' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('לא נמצאה מצלמה זמינה');
  });

  it('a frame that cannot be read is skipped and the scan continues', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setCamera({});
    const detect = vi.fn().mockRejectedValueOnce(new Error('bad frame')).mockResolvedValue([]);
    class Detector {
      detect = detect;
    }
    (window as unknown as Record<string, unknown>).BarcodeDetector = Detector;
    render(<BarcodeScanButton onScan={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'סריקת ברקוד במצלמה' }));
    const video = screen.getByLabelText('תמונת המצלמה') as HTMLVideoElement;
    Object.defineProperty(video, 'readyState', { configurable: true, value: 2 });
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    await waitFor(() => expect(detect.mock.calls.length).toBeGreaterThan(1));
  });

  it('a detector that rejects its options falls back to the default constructor', async () => {
    setCamera({});
    let calls = 0;
    (window as unknown as Record<string, unknown>).BarcodeDetector = class {
      constructor(opts?: unknown) {
        calls += 1;
        if (opts) throw new Error('unsupported option');
      }
      detect = async () => [];
    };
    render(<BarcodeScanButton onScan={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'סריקת ברקוד במצלמה' }));
    await screen.findByRole('dialog');
    expect(calls).toBe(2);
  });

  it('cancelling closes the scanner without a result', async () => {
    const onScan = vi.fn();
    setCamera({});
    render(<BarcodeScanButton onScan={onScan} />);
    await userEvent.click(screen.getByRole('button', { name: 'סריקת ברקוד במצלמה' }));
    await userEvent.click(await screen.findByRole('button', { name: 'ביטול' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onScan).not.toHaveBeenCalled();
  });
});
