import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { Providers, renderAt } from '@/test/render';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { CellPicker } from './cell-picker';
import type { Layout, Rack, StockMap } from './model';
import { slotKey } from './model';

// jsdom has no PointerEvent, so the pointer id would be dropped; keep it for these tests.
class PointerEventShim extends MouseEvent {
  pointerId: number;
  constructor(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
  }
}
if (typeof (globalThis as { PointerEvent?: unknown }).PointerEvent === 'undefined') {
  (globalThis as unknown as { PointerEvent: typeof PointerEventShim }).PointerEvent = PointerEventShim;
}

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const rack: Rack = { id: 'r1', code: 'A-01', zoneId: 'a', kind: 'rack', x: 5, z: 5, rot: 0, bays: 3, levels: 2 };
const layout = (assign: Record<string, string> = {}): Layout => ({
  width: 20,
  depth: 20,
  slotCapacity: 10,
  assign,
  zones: [{ id: 'a', name: 'א', color: '#0F6E56', x: 0, z: 0, w: 20, d: 20 }],
  racks: [rack],
  docks: [],
});
const k = (level: number, bay: number) => slotKey({ rackId: 'r1', level, bay });

beforeEach(() => {
  setFixtures({ items: [{ id: 'i1', name_he: 'שקית', sku: 'BAG', barcode: null, is_active: true, display_uom_code: 'unit', stat: { available: '0', available_display: '0' } }], shape: { profile: 'basic', capabilities: [], terminology: {}, rules: {} }, locations: [], categories: [], uoms: [], reasons: [], customers: [], suppliers: [], documents: [], moves: [], audit: [] });
});

interface Props {
  picked?: Set<string>;
  setPicked?: (next: Set<string> | ((p: Set<string>) => Set<string>)) => void;
  assign?: Record<string, string>;
  stock?: StockMap;
  selected?: { rackId: string; level: number; bay: number };
  highlightId?: string | null;
  editing?: boolean;
  onSelect?: (ref: unknown) => void;
  onStartEdit?: () => void;
  onFill?: (refs: unknown[], itemId: string | null) => boolean;
  readOnly?: boolean;
}

function picker(p: Props = {}) {
  // Resolve updater functions as React would, and keep the last resulting set on the spy.
  let cur: Set<string> = p.picked ?? new Set<string>();
  const setPicked: any = p.setPicked ?? vi.fn((n: unknown) => {
    cur = typeof n === 'function' ? (n as (x: Set<string>) => Set<string>)(cur) : (n as Set<string>);
    setPicked.resolved = cur;
  });
  const props = {
    picked: p.picked ?? new Set<string>(),
    setPicked,
    layout: layout(p.assign),
    stock: p.stock ?? {},
    rack,
    selected: p.selected,
    highlightId: p.highlightId ?? null,
    editing: p.editing ?? true,
    onSelect: p.onSelect ?? vi.fn(),
    onStartEdit: p.onStartEdit ?? vi.fn(),
    onFill: p.onFill ?? vi.fn(() => true),
    readOnly: p.readOnly,
  };
  const view = render(<Providers><CellPicker {...(props as Parameters<typeof CellPicker>[0])} /></Providers>);
  return { ...view, props, setPicked };
}

describe('CellPicker (the front view of a rack)', () => {
  it('draws every level and bay, top level first, with the bay numbers under it', () => {
    picker();
    const table = screen.getByRole('table', { name: 'תאי המדף A-01' });
    expect(within(table).getAllByRole('button')).toHaveLength(6);
    expect(within(table).getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['2', '1']);
  });

  it('a cell states its code and what it holds: free, reserved, or with stock', () => {
    picker({ assign: { [k(1, 1)]: 'i1', [k(2, 1)]: 'i1' }, stock: { [k(1, 1)]: { itemId: 'i1', qty: 6, capacity: 10 } } });
    expect(screen.getByRole('button', { name: /תא A-01-1-01: ≈ 6/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /תא A-01-2-01: שמור למוצר, אין במלאי/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /תא A-01-2-02: פנוי/ })).toBeInTheDocument();
  });

  it('a plain click opens one cell in the panel', async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    picker({ onSelect });
    await user.click(screen.getByRole('button', { name: /תא A-01-1-02/ }));
    expect(onSelect).toHaveBeenCalled();
  });

  it('the select mode switches taps into adding and removing cells', async () => {
    const user = userEvent.setup();
    const { setPicked } = picker();
    await user.click(screen.getByRole('button', { name: 'בחירת כמה תאים' }));
    await user.click(screen.getByRole('button', { name: /תא A-01-1-02/ }));
    expect(setPicked).toHaveBeenCalled();
  });

  it('Enter and Space open a cell, or add it when a modifier is held', () => {
    const onSelect = vi.fn();
    const { setPicked } = picker({ onSelect });
    const cell = screen.getByRole('button', { name: /תא A-01-2-01/ });
    fireEvent.keyDown(cell, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalled();
    fireEvent.keyDown(cell, { key: 'Enter', shiftKey: true });
    expect(setPicked).toHaveBeenCalled();
    fireEvent.keyDown(cell, { key: 'a' });
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('a read-only picker opens a cell on Enter without choosing several', () => {
    const onSelect = vi.fn();
    const { setPicked } = picker({ readOnly: true, onSelect });
    expect(screen.queryByRole('button', { name: 'בחירת כמה תאים' })).toBeNull();
    fireEvent.keyDown(screen.getByRole('button', { name: /תא A-01-1-01/ }), { key: 'Enter', shiftKey: true });
    expect(onSelect).toHaveBeenCalled();
    expect(setPicked).not.toHaveBeenCalled();
    expect(screen.queryByText('גררו על כמה תאים כדי לבחור אותם יחד')).toBeNull();
  });

  it('a chosen set is shown with its count, and can be cleared or cancelled', async () => {
    const user = userEvent.setup();
    const { setPicked } = picker({ picked: new Set([k(1, 1), k(1, 2)]) });
    expect(screen.getByRole('group', { name: 'התאים שנבחרו' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'בטל את בחירת התאים' }));
    expect(setPicked).toHaveBeenCalled();
  });

  it('a single chosen cell is named in the singular', () => {
    picker({ picked: new Set([k(1, 1)]) });
    expect(screen.getByText('תא אחד נבחר')).toBeInTheDocument();
  });

  it('filling the chosen cells with a product applies it and clears the choice', async () => {
    const onFill = vi.fn(() => true);
    const user = userEvent.setup();
    const { setPicked } = picker({ picked: new Set([k(1, 1)]), onFill });
    await user.click(screen.getByRole('button', { name: /מוצר למילוי התאים/ }));
    await user.type(await screen.findByPlaceholderText(/שם, מק״ט/), 'שקית');
    await user.click(await screen.findByRole('option', { name: (n) => n.includes('שקית') }));
    expect(onFill).toHaveBeenCalledWith([expect.objectContaining({ rackId: 'r1', level: 1, bay: 1 })], 'i1');
    expect(setPicked).toHaveBeenCalled();
  });

  it('clearing the chosen cells empties them; starting an edit happens first when not editing', async () => {
    const onStartEdit = vi.fn();
    const onFill = vi.fn(() => true);
    const user = userEvent.setup();
    picker({ picked: new Set([k(2, 2)]), editing: false, onStartEdit, onFill });
    await user.click(screen.getByRole('button', { name: 'פנה את התאים שנבחרו' }));
    expect(onStartEdit).toHaveBeenCalled();
    expect(onFill).toHaveBeenCalledWith(expect.any(Array), null);
  });

  it('a refused fill keeps the choice', async () => {
    const setPicked = vi.fn();
    const user = userEvent.setup();
    picker({ picked: new Set([k(1, 1)]), setPicked, onFill: () => false });
    await user.click(screen.getByRole('button', { name: 'פנה את התאים שנבחרו' }));
    expect(setPicked).not.toHaveBeenCalled();
  });

  it('a highlighted product dims the cells of the others', () => {
    picker({ assign: { [k(1, 1)]: 'i1', [k(1, 2)]: 'other' }, highlightId: 'i1' });
    expect(screen.getByRole('button', { name: /תא A-01-1-02/ })).toHaveClass('opacity-40');
    expect(screen.getByRole('button', { name: /תא A-01-1-01/ })).not.toHaveClass('opacity-40');
  });

  it('a cell open in the panel is ringed when nothing is chosen', () => {
    picker({ selected: { rackId: 'r1', level: 2, bay: 3 } });
    expect(screen.getByRole('button', { name: /תא A-01-2-03/ })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('CellPicker pointer selection', () => {
  let cells: Map<string, HTMLElement>;
  beforeEach(() => {
    cells = new Map();
    document.elementFromPoint = (x: number) => cells.get(String(x)) ?? null;
  });
  afterEach(() => {
    (document as unknown as { elementFromPoint?: unknown }).elementFromPoint = undefined;
  });

  it('a drag across cells chooses the rectangle between them', () => {
    const { setPicked } = picker();
    const from = screen.getByRole('button', { name: /תא A-01-1-01/ });
    const to = screen.getByRole('button', { name: /תא A-01-2-02/ });
    cells.set('200', to);
    fireEvent.pointerDown(from, { button: 0, pointerId: 1, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 200, clientY: 0 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 200, clientY: 0 });
    const applied = setPicked.resolved as Set<string>;
    expect([...applied].sort()).toEqual([k(1, 1), k(1, 2), k(2, 1), k(2, 2)].sort());
  });

  it('a drag with a modifier adds to the existing choice', () => {
    const { setPicked } = picker({ picked: new Set([k(2, 3)]) });
    const from = screen.getByRole('button', { name: /תא A-01-1-01/ });
    const to = screen.getByRole('button', { name: /תא A-01-1-02/ });
    cells.set('200', to);
    fireEvent.pointerDown(from, { button: 0, pointerId: 2, shiftKey: true, clientX: 0 });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 200 });
    fireEvent.pointerUp(window, { pointerId: 2 });
    const applied = setPicked.resolved as Set<string>;
    expect(applied.has(k(2, 3))).toBe(true);
    expect(applied.has(k(1, 1))).toBe(true);
  });

  it('a plain click with a choice clears it; without one it opens the cell', () => {
    const setPicked = vi.fn();
    const onSelect = vi.fn();
    const { unmount } = picker({ setPicked, picked: new Set([k(1, 1)]) });
    const cell = screen.getByRole('button', { name: /תא A-01-1-01/ });
    fireEvent.pointerDown(cell, { button: 0, pointerId: 3 });
    fireEvent.pointerUp(window, { pointerId: 3 });
    expect(setPicked).toHaveBeenCalled();
    unmount();
    picker({ onSelect, setPicked: vi.fn() });
    fireEvent.pointerDown(screen.getByRole('button', { name: /תא A-01-2-02/ }), { button: 0, pointerId: 4 });
    fireEvent.pointerUp(window, { pointerId: 4 });
    expect(onSelect).toHaveBeenCalled();
  });

  it('a click with the select mode adds or removes the cell', () => {
    const setPicked = vi.fn();
    picker({ setPicked });
    fireEvent.click(screen.getByRole('button', { name: 'בחירת כמה תאים' }));
    fireEvent.pointerDown(screen.getByRole('button', { name: /תא A-01-1-03/ }), { button: 0, pointerId: 5 });
    fireEvent.pointerUp(window, { pointerId: 5 });
    expect(setPicked).toHaveBeenCalled();
  });

  it('a cancelled pointer and a non-primary button do nothing', () => {
    const setPicked = vi.fn();
    picker({ setPicked });
    fireEvent.pointerDown(screen.getByRole('button', { name: /תא A-01-1-01/ }), { button: 2, pointerId: 6 });
    fireEvent.pointerUp(window, { pointerId: 6 });
    fireEvent.pointerDown(screen.getByRole('button', { name: /תא A-01-1-01/ }), { button: 0, pointerId: 7 });
    fireEvent.pointerCancel(window);
    fireEvent.pointerUp(window, { pointerId: 7 });
    expect(setPicked).not.toHaveBeenCalled();
  });

  it('a read-only grid ignores drags', () => {
    const setPicked = vi.fn();
    picker({ setPicked, readOnly: true });
    fireEvent.pointerDown(screen.getByRole('button', { name: /תא A-01-1-01/ }), { button: 0, pointerId: 8 });
    fireEvent.pointerUp(window, { pointerId: 8 });
    expect(setPicked).not.toHaveBeenCalled();
  });
});

void renderAt;
void within;
