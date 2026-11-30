import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemFull } from '@/api/client';
import { BarcodeLabelPrint, BarcodeSvg } from './barcode-label';

const item = (over: Record<string, unknown>) =>
  ({
    id: 'i1',
    name_he: 'שקית אשפה 75×90 ס״מ, 28 מיקרון',
    sku: 'BAG-75x90',
    barcode: '7290000011111',
    spec: { size_w_cm: '75', size_h_cm: '90', micron: '28' },
    ...over,
  }) as unknown as ItemFull;

describe('BarcodeSvg', () => {
  it('draws the Code 128 bars for the value with a quiet zone, labelled for assistive tech', () => {
    const { container } = render(<BarcodeSvg value="ABC-123" height={40} className="x" />);
    const svg = screen.getByRole('img', { name: 'ברקוד ABC-123' });
    expect(svg).toHaveAttribute('data-barcode', 'ABC-123');
    expect(svg).toHaveClass('x');
    expect(svg.getAttribute('viewBox')).toMatch(/^0 0 \d+ 40$/);
    expect(container.querySelector('path')!.getAttribute('d')).toContain('M');
  });

  it('draws nothing for a value that cannot be encoded', () => {
    const { container } = render(<BarcodeSvg value="שלום" />);
    expect(container.querySelector('svg')).toBeNull();
  });
});

describe('BarcodeLabelPrint', () => {
  let printed: number;
  beforeEach(() => {
    printed = 0;
    // The label's own @media screen rule hides it; jsdom applies that rule, so queries accept hidden nodes.
    window.print = vi.fn(() => {
      printed += 1;
    });
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('prints the label after it mounts and shows the name, specs and barcode', () => {
    render(<BarcodeLabelPrint item={item({})} onDone={() => {}} />);
    // jsdom applies the sheet's own @media rule, which makes role queries skip it; query the DOM directly.
    expect(document.querySelector('[role="region"][aria-label="מדבקת ברקוד להדפסה"]')).not.toBeNull();
    expect(screen.getByText('שקית אשפה 75×90 ס״מ')).toBeInTheDocument();
    expect(document.querySelector('[data-barcode="7290000011111"]')).not.toBeNull();
    expect(screen.getByText('BAG-75x90')).toBeInTheDocument();
    expect(printed).toBe(0);
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(printed).toBe(1);
  });

  it('encodes the SKU when the product has no barcode, and shows no second line', () => {
    render(<BarcodeLabelPrint item={item({ barcode: null })} onDone={() => {}} />);
    expect(document.querySelector('[data-barcode="BAG-75x90"]')).not.toBeNull();
    expect(screen.queryByText('7290000011111')).toBeNull();
  });

  it('calls onDone after the browser finishes printing, and removes its listeners on unmount', () => {
    const onDone = vi.fn();
    const { unmount } = render(<BarcodeLabelPrint item={item({})} onDone={onDone} />);
    act(() => {
      window.dispatchEvent(new Event('afterprint'));
    });
    expect(onDone).toHaveBeenCalledTimes(1);
    unmount();
    act(() => {
      window.dispatchEvent(new Event('afterprint'));
    });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending print when unmounted before the timer fires', () => {
    const { unmount } = render(<BarcodeLabelPrint item={item({})} onDone={() => {}} />);
    unmount();
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(printed).toBe(0);
  });
});
