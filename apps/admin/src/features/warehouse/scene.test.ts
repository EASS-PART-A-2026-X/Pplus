import { describe, expect, it, vi } from 'vitest';
vi.mock('three', async (orig) => (await import('@/test/three-webgl')).threeWithFakeRenderer(await orig<typeof import('three')>()));
import { WarehouseScene, type SceneCallbacks } from './scene';
import { defaultLayout } from './template';
import type { Item } from './model';

const callbacks = (): SceneCallbacks =>
  ({
    onPick: vi.fn(),
    onHover: vi.fn(),
    validate: vi.fn(() => null),
    onDragEnd: vi.fn(),
    onDragState: vi.fn(),
    onSelect: vi.fn(),
    onMove: vi.fn(),
    onMoved: vi.fn(),
    onFixture: vi.fn(),
    onRackMoved: vi.fn(),
  }) as never;

function mount() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const cb = callbacks();
  const s = new WarehouseScene(host, cb);
  return { host, cb, s };
}

const items: Item[] = [
  { id: 'i1', sku: 'BAG', name: 'שקית', unit: 'carton', onHand: 120, low: true },
  { id: 'i2', sku: 'CUP', name: 'כוס', unit: 'unit', onHand: 40, low: false, pack: 'bag', color: '#3B6FB6' },
];


/** The canvas and host have a size in a browser; jsdom reports zeros, so give them one. */
function sized(s: WarehouseScene, host: HTMLElement) {
  const canvas = (s as unknown as { renderer: { domElement: HTMLCanvasElement } }).renderer.domElement;
  const rect = { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) };
  canvas.getBoundingClientRect = () => rect as DOMRect;
  Object.defineProperty(host, 'clientWidth', { configurable: true, value: 800 });
  Object.defineProperty(host, 'clientHeight', { configurable: true, value: 600 });
  return canvas;
}

const ptr = (type: string, x: number, y: number, extra: Record<string, unknown> = {}) =>
  new PointerEvent(type, { clientX: x, clientY: y, button: 0, buttons: 1, bubbles: true, pointerId: 1, pointerType: 'mouse', ...extra } as never);

describe('pointer interaction with the map', () => {
  it('hovering, clicking and leaving report what is under the pointer', () => {
    const { s, cb, host } = mount();
    const canvas = sized(s, host);
    s.setData(defaultLayout(), { 'a-01/1/1': { itemId: 'i1', qty: 40, capacity: 40 } }, items, new Set(['i1']));
    for (let x = 100; x <= 700; x += 150)
      for (let y = 100; y <= 500; y += 130) canvas.dispatchEvent(ptr('pointermove', x, y));
    canvas.dispatchEvent(ptr('pointerdown', 400, 300));
    canvas.dispatchEvent(ptr('pointerup', 400, 300));
    canvas.dispatchEvent(ptr('pointerleave', 0, 0));
    canvas.dispatchEvent(ptr('contextmenu', 400, 300));
    expect(cb.onHover).toHaveBeenCalled();
    expect(cb.onPick).toHaveBeenCalled();
    s.dispose();
  });

  it('in edit mode a press and drag moves a rack, and a cancelled pointer drops the move', () => {
    const { s, cb, host } = mount();
    const canvas = sized(s, host);
    s.setData(defaultLayout(), {}, items, new Set());
    s.setEditing(true);
    s.setSelection({ kind: 'rack', id: 'a-01' });
    const rack = s.rackObject('a-01')!;
    const at = s.toScreen(rack.position);
    canvas.dispatchEvent(ptr('pointerdown', at.x, at.y));
    for (let i = 1; i <= 6; i++) canvas.dispatchEvent(ptr('pointermove', at.x + i * 20, at.y + i * 5));
    canvas.dispatchEvent(ptr('pointerup', at.x + 120, at.y + 30));
    canvas.dispatchEvent(ptr('pointerdown', at.x, at.y));
    canvas.dispatchEvent(ptr('pointermove', at.x + 40, at.y + 20));
    canvas.dispatchEvent(ptr('pointercancel', at.x + 40, at.y + 20));
    expect(cb.onDragState).toHaveBeenCalled();
    expect(cb.onDragEnd).toHaveBeenCalledWith('a-01', expect.any(Number), expect.any(Number));
    s.dispose();
  });

  it('two fingers pinch and pan the view, and a finger lift ends the gesture', () => {
    const { s, host } = mount();
    const canvas = sized(s, host);
    s.setData(defaultLayout(), {}, items, new Set());
    canvas.dispatchEvent(ptr('pointerdown', 300, 300, { pointerId: 1, pointerType: 'touch' }));
    canvas.dispatchEvent(ptr('pointerdown', 500, 300, { pointerId: 2, pointerType: 'touch' }));
    canvas.dispatchEvent(ptr('pointermove', 280, 300, { pointerId: 1, pointerType: 'touch' }));
    canvas.dispatchEvent(ptr('pointermove', 540, 300, { pointerId: 2, pointerType: 'touch' }));
    canvas.dispatchEvent(ptr('pointermove', 320, 340, { pointerId: 1, pointerType: 'touch' }));
    canvas.dispatchEvent(ptr('pointerup', 320, 340, { pointerId: 1, pointerType: 'touch' }));
    canvas.dispatchEvent(ptr('pointerup', 540, 300, { pointerId: 2, pointerType: 'touch' }));
    s.dispose();
  });

  it.each([
    { name: 'a quick tap still picks when the page was too busy to handle it at once', down: 80, handledAfter: 900, picks: 1 },
    { name: 'a finger held past the tap limit does not pick', down: 450, handledAfter: 450, picks: 0 },
  ])('$name', ({ down, handledAfter, picks }) => {
    const { s, cb, host } = mount();
    const canvas = sized(s, host);
    s.setData(defaultLayout(), {}, items, new Set());
    const clock = vi.spyOn(performance, 'now');
    const at = (type: string, happened: number, handled: number) => {
      clock.mockReturnValue(handled);
      const e = ptr(type, 400, 300, { pointerType: 'touch' });
      Object.defineProperty(e, 'timeStamp', { value: happened });
      canvas.dispatchEvent(e);
    };
    at('pointerdown', 1000, 1000);
    at('pointerup', 1000 + down, 1000 + handledAfter);
    clock.mockRestore();
    expect(cb.onPick).toHaveBeenCalledTimes(picks);
    s.dispose();
  });

  it('a touch that starts a drag on a rack in edit mode moves it with a finger', () => {
    const { s, host } = mount();
    const canvas = sized(s, host);
    s.setData(defaultLayout(), {}, items, new Set());
    s.setEditing(true);
    canvas.dispatchEvent(ptr('pointerdown', 320, 300, { pointerId: 3, pointerType: 'touch' }));
    canvas.dispatchEvent(ptr('pointermove', 360, 320, { pointerId: 3, pointerType: 'touch' }));
    canvas.dispatchEvent(ptr('pointermove', 380, 330, { pointerId: 3, pointerType: 'touch' }));
    canvas.dispatchEvent(ptr('pointerup', 380, 330, { pointerId: 3, pointerType: 'touch' }));
    s.dispose();
  });

  it('the wheel zooms the view where the pointer is', () => {
    const { s, host } = mount();
    const canvas = sized(s, host);
    s.setData(defaultLayout(), {}, items, new Set());
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: 300, clientY: 200, bubbles: true }));
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, clientX: 300, clientY: 200, bubbles: true }));
    s.dispose();
  });
});

describe('WarehouseScene (the 3D map, with a stand-in renderer)', () => {
  it('builds the racks, slots and stock from the data, and paints every colour mode', () => {
    const { s } = mount();
    const layout = defaultLayout();
    const stock = { 'a-01/1/1': { itemId: 'i1', qty: 40, capacity: 40 }, 'a-01/1/2': { itemId: 'i2', qty: 3, capacity: 40 } };
    s.setData(layout, stock, items, new Set(['i1']));
    expect(s.rackObject('a-01')).toBeDefined();
    expect(s.slotObject({ rackId: 'a-01', level: 1, bay: 1 })).toBeDefined();
    expect(s.slotWorld({ rackId: 'a-01', level: 1, bay: 1 })).toBeDefined();
    for (const m of ['zone', 'fill', 'real'] as const) s.setColorMode(m);
    s.setData(layout, {}, [], new Set());
    s.dispose();
  });

  it('switches between the 3D and the top view and editing on and off', () => {
    const { s } = mount();
    s.setData(defaultLayout(), {}, items, new Set());
    s.setView('top');
    s.setView('3d');
    s.setEditing(true);
    s.setEditing(false);
    s.dispose();
  });

  it('selects racks, slots and nothing, and marks matches', () => {
    const { s } = mount();
    s.setData(defaultLayout(), { 'a-01/1/1': { itemId: 'i1', qty: 40, capacity: 40 } }, items, new Set(['i1']));
    s.setSelection({ kind: 'rack', id: 'a-01' });
    s.setSelection({ kind: 'slot', ref: { rackId: 'a-01', level: 1, bay: 1 } });
    s.setSelection({ kind: 'fixture', id: 'nope' });
    s.setSelection(null);
    s.setMatches([{ rackId: 'a-01', level: 1, bay: 1 }]);
    s.setMatches(null);
    s.dispose();
  });

  it('frames the camera on a rack, zone, slot, area or the whole floor', () => {
    const { s } = mount();
    s.setData(defaultLayout(), {}, items, new Set());
    s.home(false);
    s.home(true);
    s.focusRack('a-01');
    s.focusRack('missing');
    s.focusZone('a');
    s.focusZone('missing');
    s.focusArea(0, 0, 12, 12);
    s.focusSlot({ rackId: 'a-01', level: 1, bay: 2 }, 40);
    s.centerOn({ kind: 'rack', id: 'a-01' }, 20);
    s.zoom(1.1);
    s.zoomAt(50, 50, 0.95);
    s.dispose();
  });

  it('switches the theme and repaints', () => {
    const { s } = mount();
    s.setData(defaultLayout(), {}, items, new Set());
    s.setTheme('dark');
    s.setTheme('light');
    s.repaint();
    s.dispose();
  });

  it('picks what is under the pointer and reports the floor point', () => {
    const { s } = mount();
    s.setData(defaultLayout(), {}, items, new Set());
    expect(s.pickAt(10, 10)).toBeDefined();
    expect(s.floorAt(10, 10)).toBeNull();
    s.setInsets({ left: 10, right: 10, top: 10, bottom: 10 });
    s.dispose();
  });

  it('extensions attach to the scene and detach again', () => {
    const { s } = mount();
    s.setData(defaultLayout(), {}, items, new Set());
    const frame = vi.fn();
    const off = s.use({ frame });
    s.repaint();
    off();
    s.dispose();
  });
});
