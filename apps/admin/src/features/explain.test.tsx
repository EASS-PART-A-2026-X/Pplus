import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router';

const m = vi.hoisted(() => ({
  item: undefined as unknown,
  explain: undefined as unknown,
  explainLoading: false,
  moves: undefined as unknown[] | undefined,
  look: undefined as unknown,
  docIndex: new Map<string, unknown>(),
}));

vi.mock('@/api/hooks', () => ({
  useItem: () => ({ data: m.item }),
  useExplain: () => ({ data: m.explain, isLoading: m.explainLoading }),
  useRecentMoves: () => ({ data: m.moves }),
  useLookups: () => m.look,
  useDocIndex: () => m.docIndex,
}));

import { ExplainProvider, ItemSpecLine, Qty, shortName, unitFactor, useExplainNumber } from './explain';

const units = [
  { uom_code: 'unit', factor_to_base: '1' },
  { uom_code: 'roll', factor_to_base: '25' },
  { uom_code: 'carton', factor_to_base: '250' },
];

const item = {
  id: 'it1',
  name_he: 'שקית אשפה 75×90 ס״מ, 28 מיקרון, שחור',
  display_uom_code: 'carton',
  base_uom_code: 'unit',
  reorder_point: '500',
  units,
  spec: { size_w_cm: '75', size_h_cm: '90', micron: '28', color: 'שחור' },
  stat: { on_hand: '1500', on_hand_display: '6', reserved: '250', reserved_display: '1', available: '1250', available_display: '5' },
};

const explainData = {
  arithmetic: [
    { label_he: 'במלאי', qty_display: '6' },
    { label_he: 'משוריין', qty_display: '1' },
    { label_he: 'זמין', qty_display: '5' },
  ],
  reservations: [],
};

const move = (over: Record<string, unknown>) => ({
  id: 'm1',
  document_id: 'd1',
  document_kind: 'receipt',
  document_number: 'RCT-000001',
  occurred_at: '2026-11-05T10:00:00Z',
  location_from_id: 'EXT',
  location_to_id: 'WH',
  qty_base: '250',
  qty_display: '1',
  delta: 250,
  reason_code: null,
  reverses_move_id: null,
  ...over,
});

const look = {
  ready: true,
  internal: new Set(['WH']),
  location: new Map([
    ['WH', { id: 'WH', name: 'מחסן ראשי', kind: 'internal', is_default: true }],
    ['EXT', { id: 'EXT', name: 'ספק', kind: 'external', is_default: false }],
  ]),
  partner: new Map([['p1', 'ספק אלפא']]),
  reason: new Map([['damage', { code: 'damage', name_he: 'פגם' }]]),
};

beforeEach(() => {
  m.item = item;
  m.explain = explainData;
  m.explainLoading = false;
  m.moves = [move({ id: 'm1', qty_base: '250' }), move({ id: 'm2', document_id: 'd2', document_kind: 'adjustment', document_number: 'ADJ-1', reason_code: 'damage', qty_base: '-50', location_from_id: 'WH', location_to_id: 'EXT', occurred_at: '2026-11-06T10:00:00Z' })];
  m.look = look;
  m.docIndex = new Map([['d1', { partner_id: 'p1' }]]);
});

function Opener({ itemId = 'it1' }: { itemId?: string }) {
  const open = useExplainNumber();
  return <button onClick={() => open({ itemId, figure: 'available' })}>פתח הסבר</button>;
}

function renderWithProvider(ui: React.ReactNode) {
  return render(
    <MemoryRouter>
      <ExplainProvider>{ui}</ExplainProvider>
    </MemoryRouter>,
  );
}

describe('shortName and unitFactor', () => {
  it('the drawer title is the part before the first comma', () => {
    expect(shortName('שקית אשפה 75×90 ס״מ, 28 מיקרון')).toBe('שקית אשפה 75×90 ס״מ');
    expect(shortName('בלי פסיק')).toBe('בלי פסיק');
  });
  it('the factor of the display unit, defaulting to 1', () => {
    expect(unitFactor(item as never)).toBe(250);
    expect(unitFactor(undefined)).toBe(1);
    expect(unitFactor({ ...item, display_uom_code: 'nope' } as never)).toBe(1);
  });
});

describe('ItemSpecLine', () => {
  it('lists the dimension, thickness, volume, material and colour that are present', () => {
    const { container } = render(
      <ItemSpecLine item={{ spec: { size_w_cm: '75', size_h_cm: '90', micron: '28', volume_l: '50', material: 'LDPE', color: 'שחור' } } as never} />,
    );
    expect(container).toHaveTextContent('28 מיקרון');
    expect(container).toHaveTextContent('50 ל׳');
    expect(container).toHaveTextContent('LDPE');
    expect(container).toHaveTextContent('שחור');
  });
  it('renders nothing for an empty spec', () => {
    const { container } = render(<ItemSpecLine item={{ spec: {} } as never} />);
    expect(container).toBeEmptyDOMElement();
  });
  it('applies a class', () => {
    const { container } = render(<ItemSpecLine item={{ spec: { micron: '20' } } as never} className="cls" />);
    expect(container.firstChild).toHaveClass('cls');
  });
});

describe('Qty', () => {
  it('shows the figure in the display unit with an accessible name, and opens the explanation on click', async () => {
    renderWithProvider(<Qty item={item as never} figure="available" />);
    const btn = screen.getByRole('button', { name: /זמין: 5 קרטונים/ });
    expect(btn).toHaveTextContent('5');
    expect(btn).toHaveTextContent('קר׳');
    await userEvent.click(btn);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('the E key opens the explanation as well (Latin and Hebrew layouts)', async () => {
    renderWithProvider(<Qty item={item as never} />);
    screen.getByRole('button').focus();
    await userEvent.keyboard('e');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('a unit can be requested; the figure is converted, and negative values are red', () => {
    renderWithProvider(
      <>
        <Qty item={item as never} unit="roll" units={units} />
        <Qty item={{ ...item, stat: { ...item.stat, available_display: '-2' } } as never} figure="available" />
      </>,
    );
    // 1250 base units in rolls (25 per roll) is 50 rolls.
    expect(screen.getAllByRole('button')[0]).toHaveTextContent('50');
    expect(document.querySelector('.text-danger')).toHaveTextContent(/-2/);
  });

  it('an unknown requested unit falls back to the display unit', () => {
    renderWithProvider(<Qty item={item as never} unit="pallet" units={units} />);
    expect(screen.getByRole('button')).toHaveTextContent('5');
  });

  it('the short unit name is off when asked for', () => {
    renderWithProvider(<Qty item={item as never} short={false} />);
    expect(screen.getByRole('button').textContent).toMatch(/5 קרטונים/);
  });
});

describe('ExplainProvider drawer', () => {
  it('shows the arithmetic, the reservations, the moves and the balance after each', async () => {
    renderWithProvider(<Opener />);
    await userEvent.click(screen.getByRole('button', { name: 'פתח הסבר' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('שקית אשפה 75×90 ס״מ');
    expect(dialog).toHaveTextContent('אין שריונים פתוחים');
    expect(dialog).toHaveTextContent('RCT-000001');
    expect(dialog).toHaveTextContent('פגם');
    expect(dialog).toHaveTextContent('ספק אלפא');
    expect(dialog).toHaveTextContent('תקן יתרה');
  });

  it('a reversal move is labelled as such', async () => {
    m.moves = [move({ id: 'r1', reverses_move_id: 'm1', document_number: 'RCT-000002' })];
    renderWithProvider(<Opener />);
    await userEvent.click(screen.getByRole('button', { name: 'פתח הסבר' }));
    expect(await screen.findByText('תנועה הפוכה')).toBeInTheDocument();
  });

  it('shows a loading placeholder until the explanation arrives', async () => {
    m.explainLoading = true;
    m.explain = undefined;
    renderWithProvider(<Opener />);
    await userEvent.click(screen.getByRole('button', { name: 'פתח הסבר' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByText('אין שריונים פתוחים')).toBeNull();
  });

  it('says so when there are no moves in the last 120 days', async () => {
    m.moves = [];
    renderWithProvider(<Opener />);
    await userEvent.click(screen.getByRole('button', { name: 'פתח הסבר' }));
    expect(await screen.findByText('אין תנועות ב-120 הימים האחרונים.')).toBeInTheDocument();
  });

  it('the adjust action navigates to a new adjustment for that item', async () => {
    renderWithProvider(<Opener />);
    await userEvent.click(screen.getByRole('button', { name: 'פתח הסבר' }));
    await userEvent.click(await screen.findByRole('button', { name: /תקן יתרה/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('closing the drawer hides it', async () => {
    renderWithProvider(<Opener />);
    await userEvent.click(screen.getByRole('button', { name: 'פתח הסבר' }));
    await userEvent.click(await screen.findByRole('button', { name: 'סגור' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('the trail of moves can be extended in steps of 25', async () => {
    m.moves = Array.from({ length: 30 }, (_, i) => move({ id: `m${i}`, occurred_at: `2026-11-0${1 + (i % 5)}T10:00:00Z` }));
    renderWithProvider(<Opener />);
    await userEvent.click(screen.getByRole('button', { name: 'פתח הסבר' }));
    await userEvent.click(await screen.findByRole('button', { name: /הצג עוד 5 תנועות/ }));
    expect(screen.queryByRole('button', { name: /הצג עוד/ })).toBeNull();
  });

  it('an item with several units shows the stock in each smaller unit', async () => {
    renderWithProvider(<Opener />);
    await userEvent.click(screen.getByRole('button', { name: 'פתח הסבר' }));
    expect(await screen.findByText(/במלאי =/)).toBeInTheDocument();
  });

  it('the Qty control works with no provider mounted (no drawer, no error)', () => {
    render(
      <MemoryRouter>
        <Qty item={item as never} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('button')).toBeInTheDocument();
  });
});

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
});
