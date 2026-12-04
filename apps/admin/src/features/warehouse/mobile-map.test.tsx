import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChipRadios, MapSheet, useMapGestures, useViewportCover } from './mobile-map';

/** jsdom lays nothing out: the stage is 800 px tall and the sheet's header 60 px. */
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(60);
});

function Sheet(props: Partial<Parameters<typeof MapSheet>[0]> & { onSnap?: (s: 'peek' | 'half' | 'full') => void }) {
  const { onSnap = () => {}, snap = 'peek', ...rest } = props;
  return (
    <div>
      <MapSheet
        snap={snap}
        onSnap={onSnap}
        hidden={false}
        label="לוח הפרטים"
        title="מדף A-01"
        count="3 מוצרים"
        onGeometry={() => {}}
        onTravel={() => {}}
        {...rest}
      >
        <p>תוכן הלוח</p>
      </MapSheet>
    </div>
  );
}

describe('MapSheet', () => {
  it('measures its snap points from the stage: half and 90 percent of its height', async () => {
    const onGeometry = vi.fn();
    render(<Sheet onGeometry={onGeometry} />);
    await waitFor(() => expect(onGeometry).toHaveBeenCalledWith({ peek: 60, half: 400, full: 720 }));
  });

  it('is a named landmark, and its body is out of the tab order while folded', () => {
    render(<Sheet />);
    expect(screen.getByRole('complementary', { name: 'לוח הפרטים' })).toBeInTheDocument();
    expect(screen.getByText('תוכן הלוח').closest('.wh-sheet-body')).toHaveAttribute('inert');
  });

  it('tapping the handle opens it half way, and tapping again folds it', async () => {
    const user = userEvent.setup();
    const onSnap = vi.fn();
    const { rerender } = render(<Sheet onSnap={onSnap} snap="peek" />);
    await user.click(screen.getByRole('button', { name: 'פתח את לוח הפרטים' }));
    expect(onSnap).toHaveBeenLastCalledWith('half');
    rerender(<Sheet onSnap={onSnap} snap="half" />);
    await user.click(screen.getByRole('button', { name: 'מזער את לוח הפרטים' }));
    expect(onSnap).toHaveBeenLastCalledWith('peek');
  });

  it('the arrow keys step through the snap points, and stop at the ends', () => {
    const onSnap = vi.fn();
    const { rerender } = render(<Sheet onSnap={onSnap} snap="peek" />);
    const toggle = screen.getByRole('button', { name: 'פתח את לוח הפרטים' });
    fireEvent.keyDown(toggle, { key: 'ArrowUp' });
    expect(onSnap).toHaveBeenLastCalledWith('half');
    fireEvent.keyDown(toggle, { key: 'ArrowDown' });
    expect(onSnap).toHaveBeenLastCalledWith(expect.anything());
    rerender(<Sheet onSnap={onSnap} snap="full" />);
    onSnap.mockClear();
    fireEvent.keyDown(screen.getByRole('button', { name: 'מזער את לוח הפרטים' }), { key: 'ArrowUp' });
    expect(onSnap).not.toHaveBeenCalled();
  });

  it('Escape folds an open sheet and gives focus back to its handle', () => {
    const onSnap = vi.fn();
    render(<Sheet onSnap={onSnap} snap="half" />);
    const toggle = screen.getByRole('button', { name: 'מזער את לוח הפרטים' });
    fireEvent.keyDown(toggle, { key: 'Escape' });
    expect(onSnap).toHaveBeenCalledWith('peek');
    expect(toggle).toHaveFocus();
  });

  it('a fast flick of the handle upwards carries the sheet on to its full height', async () => {
    const onSnap = vi.fn();
    const onTravel = vi.fn();
    render(<Sheet onSnap={onSnap} snap="peek" onTravel={onTravel} />);
    const head = document.querySelector('.wh-sheet-head') as HTMLElement;
    await waitFor(() => expect(head).toBeInTheDocument());
    head.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientY: 500, button: 0, bubbles: true }));
    head.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientY: 200, bubbles: true }));
    expect(onTravel).toHaveBeenLastCalledWith(expect.any(Number), false);
    head.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientY: 200, bubbles: true }));
    // Dispatched in one instant, the drag is a flick: it goes on to the next snap point, the full one.
    expect(onSnap).toHaveBeenLastCalledWith('full');
  });

  it('a drag that lands back on its own snap point just settles there', async () => {
    const onSnap = vi.fn();
    render(<Sheet onSnap={onSnap} snap="peek" />);
    const head = document.querySelector('.wh-sheet-head') as HTMLElement;
    await waitFor(() => expect(head).toBeInTheDocument());
    head.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, clientY: 500, button: 0, bubbles: true }));
    head.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, clientY: 498, bubbles: true }));
    head.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, clientY: 498, bubbles: true }));
    expect(onSnap).not.toHaveBeenCalled();
  });
});

describe('useMapGestures', () => {
  function setup(handlers: { start: () => void; end: () => void; tap: () => void }) {
    const host = document.createElement('div');
    const canvas = document.createElement('div');
    canvas.className = 'wh-canvas';
    host.appendChild(canvas);
    document.body.appendChild(host);
    const ref = { current: host };
    const hook = renderHook(() => useMapGestures(ref, true, handlers));
    return { canvas, hook };
  }
  const ptr = (type: string, id: number, x: number, y: number) => new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, bubbles: true });

  it('a press and a drag on the map is one gesture from start to end', () => {
    const handlers = { start: vi.fn(), end: vi.fn(), tap: vi.fn() };
    const { canvas } = setup(handlers);
    canvas.dispatchEvent(ptr('pointerdown', 1, 10, 10));
    canvas.dispatchEvent(ptr('pointermove', 1, 40, 10));
    canvas.dispatchEvent(ptr('pointerup', 1, 40, 10));
    expect(handlers.start).toHaveBeenCalledTimes(1);
    expect(handlers.end).toHaveBeenCalledTimes(1);
    expect(handlers.tap).not.toHaveBeenCalled();
  });

  it('a press that does not move is a tap', () => {
    const handlers = { start: vi.fn(), end: vi.fn(), tap: vi.fn() };
    const { canvas } = setup(handlers);
    canvas.dispatchEvent(ptr('pointerdown', 1, 10, 10));
    canvas.dispatchEvent(ptr('pointerup', 1, 10, 10));
    expect(handlers.tap).toHaveBeenCalledTimes(1);
    expect(handlers.start).not.toHaveBeenCalled();
  });

  it('two fingers count as one gesture, and the map is only touched on the canvas itself', () => {
    const handlers = { start: vi.fn(), end: vi.fn(), tap: vi.fn() };
    const { canvas } = setup(handlers);
    canvas.dispatchEvent(ptr('pointerdown', 1, 10, 10));
    canvas.dispatchEvent(ptr('pointerdown', 2, 90, 10));
    canvas.dispatchEvent(ptr('pointerup', 1, 90, 10));
    canvas.dispatchEvent(ptr('pointerup', 2, 90, 10));
    expect(handlers.start).toHaveBeenCalledTimes(1);
    expect(handlers.end).toHaveBeenCalledTimes(1);
    const outside = document.createElement('div');
    document.body.appendChild(outside);
    outside.dispatchEvent(ptr('pointerdown', 3, 0, 0));
    expect(handlers.start).toHaveBeenCalledTimes(1);
  });

  it('the wheel starts a zoom that ends once the wheel settles', async () => {
    vi.useFakeTimers();
    try {
      const handlers = { start: vi.fn(), end: vi.fn(), tap: vi.fn() };
      const { canvas } = setup(handlers);
      canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -10, bubbles: true }));
      expect(handlers.start).toHaveBeenCalledTimes(1);
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(handlers.end).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ChipRadios', () => {
  it('is a radio group; choosing an option reports it, and an icon chip is named by its label', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ChipRadios
        label="זווית מבט"
        value="top"
        onChange={onChange}
        options={[
          { id: 'top', label: 'מבט־על' },
          { id: '3d', label: 'תלת־ממד', icon: <span>ג</span> },
        ]}
      />,
    );
    expect(screen.getByRole('radio', { name: 'מבט־על' })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('radio', { name: 'תלת־ממד' }));
    expect(onChange).toHaveBeenCalledWith('3d');
  });

  it('shows the name beside an icon, so the chip is not a bare glyph', () => {
    render(<ChipRadios label="זווית מבט" value="top" onChange={() => {}} options={[{ id: 'top', label: 'מבט־על', icon: <span>ג</span> }]} />);
    const chip = screen.getByRole('radio', { name: 'מבט־על' });
    expect(chip).toHaveTextContent('מבט־על');
    expect(chip).toHaveAttribute('title', 'מבט־על');
  });
});

describe('useViewportCover', () => {
  afterEach(() => {
    document.querySelector('meta[name=viewport]')?.remove();
  });

  it('asks for the full-screen safe area only while it is on, and puts the page back afterwards', () => {
    const meta = document.createElement('meta');
    meta.name = 'viewport';
    meta.content = 'width=device-width';
    document.head.appendChild(meta);
    const { rerender, unmount } = renderHook(({ on }) => useViewportCover(on), { initialProps: { on: true } });
    expect(meta.content).toBe('width=device-width, viewport-fit=cover');
    rerender({ on: false });
    expect(meta.content).toBe('width=device-width');
    unmount();
  });
});
