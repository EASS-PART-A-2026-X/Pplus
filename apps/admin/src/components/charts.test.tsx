import { act, render, screen } from '@testing-library/react';
import { fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FlowBars, Sparkline, StepChart, StockGauge } from './charts';

/*
 * The charts size themselves with a ResizeObserver. jsdom has none, so each test installs one that
 * reports a fixed width straight away, and the charts render their SVG.
 */
let width = 400;
class FixedRO {
  constructor(private cb: ResizeObserverCallback) {}
  observe(el: Element) {
    this.cb([{ contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver);
    void el;
  }
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  width = 400;
  vi.stubGlobal('ResizeObserver', FixedRO);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const d = (iso: string) => new Date(iso);

describe('StepChart', () => {
  const points = [
    { x: d('2026-11-01T10:00:00Z'), y: 10 },
    { x: d('2026-11-03T10:00:00Z'), y: 4, notes: ['משלוח SHP-1 · -6'] },
    { x: d('2026-11-05T10:00:00Z'), y: 20, notes: ['קבלה RCT-1 · +16'] },
  ];

  it('draws the stock line as an accessible image with its unit', () => {
    render(<StepChart points={points} unit="יח׳" reference={5} referenceLabel="נקודת הזמנה" />);
    expect(screen.getByRole('img', { name: 'רמת מלאי לאורך זמן, ביח׳' })).toBeInTheDocument();
  });

  it('shows the reorder-point reference with its label', () => {
    render(<StepChart points={points} unit="יח׳" reference={5} referenceLabel="נקודת הזמנה" />);
    expect(screen.getByText(/נקודת הזמנה 5/)).toBeInTheDocument();
  });

  it('hovering a point shows its date, value and notes in a tooltip', () => {
    const { container } = render(<StepChart points={points} unit="יח׳" />);
    const svg = screen.getByRole('img');
    // Pointer at the right edge lands on the last point.
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    fireEvent.pointerMove(svg, { clientX: 390 });
    expect(container).toHaveTextContent('20 יח׳');
    expect(container).toHaveTextContent('קבלה RCT-1 · +16');
    fireEvent.pointerLeave(svg);
    expect(container).not.toHaveTextContent('קבלה RCT-1 · +16');
  });

  it('a click on a point with notes selects it when a selector is given', () => {
    const onSelect = vi.fn();
    render(<StepChart points={points} unit="יח׳" onSelect={onSelect} selectHint="לחץ לפתיחת המסמך" />);
    const svg = screen.getByRole('img');
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    fireEvent.pointerMove(svg, { clientX: 390 });
    fireEvent.click(svg);
    expect(onSelect).toHaveBeenCalledWith(2);
  });

  it('a click on a point without notes selects nothing', () => {
    const onSelect = vi.fn();
    const plain = [
      { x: d('2026-11-01T10:00:00Z'), y: 1 },
      { x: d('2026-11-02T10:00:00Z'), y: 2 },
    ];
    render(<StepChart points={plain} unit="יח׳" onSelect={onSelect} />);
    const svg = screen.getByRole('img');
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    fireEvent.pointerDown(svg, { clientX: 390 });
    fireEvent.click(svg);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('points with notes get a focusable marker that selects on click', async () => {
    const onSelect = vi.fn();
    render(<StepChart points={points} unit="יח׳" onSelect={onSelect} />);
    const markers = document.querySelectorAll<HTMLButtonElement>('[data-chart-mark]');
    expect(markers).toHaveLength(2);
    await userEvent.click(markers[0]!);
    expect(onSelect).toHaveBeenCalledWith(1);
    expect(markers[0]).toHaveAttribute('aria-label', expect.stringContaining('משלוח SHP-1'));
  });

  it('focusing a marker shows the tooltip for that point', () => {
    const { container } = render(<StepChart points={points} unit="יח׳" onSelect={() => {}} />);
    const markers = document.querySelectorAll<HTMLButtonElement>('[data-chart-mark]');
    fireEvent.focus(markers[0]!);
    expect(container).toHaveTextContent('משלוח SHP-1 · -6');
    fireEvent.blur(markers[0]!);
  });

  it('pointer entering a marker highlights its point', () => {
    const { container } = render(<StepChart points={points} unit="יח׳" onSelect={() => {}} />);
    const markers = document.querySelectorAll<HTMLButtonElement>('[data-chart-mark]');
    fireEvent.pointerEnter(markers[1]!);
    expect(container).toHaveTextContent('קבלה RCT-1 · +16');
  });

  it('compact mode drops the axes and labels', () => {
    const { container } = render(<StepChart points={points} unit="יח׳" compact />);
    expect(container.querySelectorAll('text')).toHaveLength(0);
  });

  it('full mode shows the day axis and the "today" label', () => {
    const { container } = render(<StepChart points={points} unit="יח׳" />);
    expect(container).toHaveTextContent('היום');
    expect(container.querySelectorAll('text').length).toBeGreaterThan(3);
  });

  it('renders nothing for fewer than two points or before a width is known', () => {
    width = 0;
    const { container, rerender } = render(<StepChart points={points} unit="יח׳" />);
    expect(container.querySelector('svg')).toBeNull();
    width = 400;
    rerender(<StepChart points={points.slice(0, 1)} unit="יח׳" />);
    expect(container.querySelector('svg')).toBeNull();
  });

  it('a custom accessible label replaces the default', () => {
    render(<StepChart points={points} unit="קר׳" label="מלאי קרטונים" />);
    expect(screen.getByRole('img', { name: 'מלאי קרטונים, בקר׳' })).toBeInTheDocument();
  });

  it('a zero reference draws no reference line', () => {
    const { container } = render(<StepChart points={points} unit="יח׳" reference={0} referenceLabel="x" />);
    expect(container).not.toHaveTextContent('x 0');
  });
});

describe('FlowBars', () => {
  const days = [
    { date: d('2026-11-04T10:00:00Z'), in: 30, out: 10 },
    { date: d('2026-11-05T10:00:00Z'), in: 0, out: 0 },
    { date: d('2026-11-06T10:00:00Z'), in: 5, out: 40 },
  ];

  it('is an image of inbound and outbound per day', () => {
    render(<FlowBars days={days} unit="יח׳" />);
    expect(screen.getByRole('img', { name: 'כניסות ויציאות לפי יום' })).toBeInTheDocument();
  });

  it('hovering a day shows what came in and went out', () => {
    const { container } = render(<FlowBars days={days} unit="יח׳" />);
    const svg = screen.getByRole('img');
    const groups = svg.querySelectorAll(':scope > g');
    fireEvent.pointerEnter(groups[2]!);
    expect(container).toHaveTextContent('נכנס 5');
    expect(container).toHaveTextContent('יצא 40 יח׳');
    fireEvent.pointerLeave(svg);
    expect(container).not.toHaveTextContent('נכנס 5');
  });

  it('draws bars only where there is traffic, and labels the axis', () => {
    const { container } = render(<FlowBars days={days} unit="יח׳" height={150} />);
    expect(container.querySelectorAll('rect[fill="var(--color-bag)"]')).toHaveLength(2);
    expect(container.querySelectorAll('rect[fill="var(--color-ink-2)"]')).toHaveLength(2);
    expect(container).toHaveTextContent('היום');
  });

  it('an empty series draws no axis labels', () => {
    const { container } = render(<FlowBars days={[]} unit="יח׳" />);
    expect(container.querySelectorAll('text')).toHaveLength(0);
  });

  it('renders no svg before a width is measured', () => {
    width = 0;
    const { container } = render(<FlowBars days={days} unit="יח׳" />);
    expect(container.querySelector('svg')).toBeNull();
  });
});

describe('StockGauge', () => {
  it('a healthy stock level is bag-coloured with the reorder tick', () => {
    const { container } = render(<StockGauge available={20} reorder={5} />);
    const fill = container.querySelector('.bg-bag');
    expect(fill).not.toBeNull();
    expect((fill as HTMLElement).style.width).toBe('100%');
    expect(container.querySelector('.bg-ink')).not.toBeNull();
  });

  it('below the reorder point it is signal-coloured', () => {
    const { container } = render(<StockGauge available={2} reorder={10} />);
    expect(container.querySelector('.bg-signal')).not.toBeNull();
  });

  it('at zero it is danger-coloured with no fill and no tick without a reorder point', () => {
    const { container } = render(<StockGauge available={0} reorder={0} />);
    const fill = container.querySelector('.bg-danger') as HTMLElement;
    expect(fill.style.width).toBe('0%');
    expect(container.querySelector('.bg-ink')).toBeNull();
  });

  it('a tiny positive stock still shows a visible sliver', () => {
    const { container } = render(<StockGauge available={1} reorder={1000} />);
    const fill = container.querySelector('.bg-signal') as HTMLElement;
    expect(fill.style.width).toBe('3%');
  });

  it('is decorative (hidden from assistive technology)', () => {
    const { container } = render(<StockGauge available={1} reorder={1} className="w-40" />);
    expect(container.firstChild).toHaveAttribute('aria-hidden');
    expect(container.firstChild).toHaveClass('w-40');
  });
});

describe('Sparkline', () => {
  it('draws a line for a series and a title with the range', () => {
    const { container } = render(<Sparkline values={[3, 9, 6]} reference={4} tone="signal" />);
    const svg = container.querySelector('svg')!;
    expect(svg.querySelector('title')).toHaveTextContent('3–9');
    expect(svg.querySelectorAll('path')).toHaveLength(2);
    expect(svg.querySelector('line')).not.toBeNull();
    expect(container.querySelector('circle')).not.toBeNull();
  });

  it('needs at least two values', () => {
    const { container } = render(<Sparkline values={[5]} />);
    expect(container.querySelector('svg')).toBeNull();
  });

  it('a zero reference draws no reference line', () => {
    const { container } = render(<Sparkline values={[1, 2]} reference={0} />);
    expect(container.querySelector('line')).toBeNull();
  });

  it('each tone maps to its colour', () => {
    for (const [tone, colour] of [
      ['bag', 'var(--color-bag)'],
      ['signal', 'var(--color-signal)'],
      ['danger', 'var(--color-danger)'],
    ] as const) {
      const { container, unmount } = render(<Sparkline values={[1, 2]} tone={tone} />);
      expect(container.querySelector('path[stroke]')).toHaveAttribute('stroke', colour);
      unmount();
    }
  });

  it('is decorative', () => {
    const { container } = render(<Sparkline values={[1, 2]} />);
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden');
  });
});

it('the chart stack renders together without a console error', () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  act(() => {
    render(
      <div>
        <StockGauge available={1} reorder={2} />
        <Sparkline values={[1, 2, 3]} />
      </div>,
    );
  });
  expect(document.querySelectorAll('[aria-hidden]').length).toBeGreaterThan(0);
  expect(spy).not.toHaveBeenCalled();
  spy.mockRestore();
});
