import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Boxes, Gauge, Layers } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { Alerts, CapacityField, InspectorTabs, KpiTiles, Section, useStoredTab, ZonesRacks, type PanelTab } from './inspector';
import { renderHook, act } from '@testing-library/react';
import type { Layout, Placement, StockMap } from './model';

const layout: Layout = {
  width: 20,
  depth: 20,
  slotCapacity: 10,
  assign: { 'r1/1/1': 'i1' },
  zones: [
    { id: 'a', name: 'שקיות', color: '#0F6E56', x: 0, z: 0, w: 10, d: 10 },
    { id: 'b', name: 'כוסות', color: '#3B6FB6', x: 10, z: 0, w: 10, d: 10 },
  ],
  racks: [
    { id: 'r1', code: 'A-01', zoneId: 'a', kind: 'rack', x: 3, z: 3, rot: 0, bays: 2, levels: 1 },
    { id: 'r2', code: 'B-01', zoneId: 'b', kind: 'rack', x: 13, z: 3, rot: 0, bays: 2, levels: 1 },
  ],
  docks: [],
};
const stock: StockMap = { 'r1/1/1': { itemId: 'i1', qty: 5, capacity: 10 } };

const tabs = (): PanelTab[] => [
  { id: 'over', label: 'סקירה', icon: Gauge, content: <p>סקירה</p> },
  { id: 'zones', label: 'אזורים', icon: Layers, badge: 3, tone: 'signal', content: <p>אזורים</p> },
  { id: 'cap', label: 'קיבולת', icon: Boxes, badge: 0, content: null },
];

describe('InspectorTabs', () => {
  it('shows an icon tab per topic, the active one selected, and badges only when non-zero', () => {
    render(<InspectorTabs tabs={tabs()} active="zones" onChange={() => {}} label="פאנל" />);
    expect(screen.getByRole('tab', { name: 'סקירה' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tab', { name: /אזורים/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('3')).toBeInTheDocument();
    expect(screen.getAllByRole('tab')[2]).toHaveTextContent('קיבולת');
  });

  it('clicking a tab selects it', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<InspectorTabs tabs={tabs()} active="over" onChange={onChange} label="פאנל" />);
    await user.click(screen.getByRole('tab', { name: /אזורים/ }));
    expect(onChange).toHaveBeenCalledWith('zones');
  });

  it('arrow keys move between tabs (RTL: left is next), Home and End jump, other keys do nothing', () => {
    const onChange = vi.fn();
    render(<InspectorTabs tabs={tabs()} active="over" onChange={onChange} label="פאנל" />);
    const list = screen.getByRole('tablist', { name: 'פאנל' });
    fireEvent.keyDown(list, { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith('zones');
    fireEvent.keyDown(list, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('cap');
    fireEvent.keyDown(list, { key: 'End' });
    expect(onChange).toHaveBeenLastCalledWith('cap');
    fireEvent.keyDown(list, { key: 'Home' });
    expect(onChange).toHaveBeenLastCalledWith('over');
    fireEvent.keyDown(list, { key: 'x' });
    expect(onChange).toHaveBeenCalledTimes(4);
  });
});

describe('useStoredTab', () => {
  it('keeps the last tab chosen per key, falling back when nothing is stored', () => {
    localStorage.clear();
    const { result } = renderHook(() => useStoredTab('wh.tab.view', 'over'));
    expect(result.current[0]).toBe('over');
    act(() => result.current[1]('zones'));
    expect(result.current[0]).toBe('zones');
    expect(localStorage.getItem('wh.tab.view')).toBe('zones');
  });

  it('survives a blocked store', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const { result } = renderHook(() => useStoredTab('k', 'fallback'));
    expect(result.current[0]).toBe('fallback');
    act(() => result.current[1]('next'));
    expect(result.current[0]).toBe('next');
    vi.restoreAllMocks();
  });
});

describe('Section', () => {
  it('names the region after its title, or after an explicit label', () => {
    const { rerender } = render(
      <Section icon={Layers} title="אזורים">
        <p>תוכן</p>
      </Section>,
    );
    expect(screen.getByRole('region', { name: 'אזורים' })).toBeInTheDocument();
    rerender(
      <Section title={<b>כותרת</b>} label="שם מיוחד" action={<button>פעולה</button>} className="x">
        <p>תוכן</p>
      </Section>,
    );
    expect(screen.getByRole('region', { name: 'שם מיוחד' })).toHaveClass('x');
    expect(screen.getByRole('button', { name: 'פעולה' })).toBeInTheDocument();
  });

  it('a section without a title has no heading', () => {
    render(
      <Section>
        <p>רק תוכן</p>
      </Section>,
    );
    expect(screen.queryByRole('heading')).toBeNull();
  });
});

describe('KpiTiles', () => {
  it('shows occupancy and, when there are problems, the alert tiles that open the alerts', async () => {
    const onAlerts = vi.fn();
    const user = userEvent.setup();
    render(<KpiTiles layout={layout} stock={stock} unplaced={2} low={1} onAlerts={onAlerts} />);
    expect(screen.getByText('תפוסה')).toBeInTheDocument();
    expect(screen.getByText('25%')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /לא משובצים/ }));
    expect(onAlerts).toHaveBeenCalled();
  });

  it('with no problems the alert tiles are plain and not buttons', () => {
    render(<KpiTiles layout={layout} stock={{}} unplaced={0} low={0} onAlerts={() => {}} />);
    expect(screen.queryByRole('button', { name: /לא משובצים/ })).toBeNull();
    expect(screen.getByText('מלאי נמוך')).toBeInTheDocument();
  });
});

describe('ZonesRacks', () => {
  it('lists each zone with its occupancy and its racks; each can be picked', async () => {
    const onZone = vi.fn();
    const onRack = vi.fn();
    const user = userEvent.setup();
    render(<ZonesRacks layout={layout} stock={stock} onZone={onZone} onRack={onRack} />);
    expect(screen.getByText('1/2')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /שקיות/ }));
    expect(onZone).toHaveBeenCalledWith('a');
    await user.click(screen.getByRole('button', { name: 'B-01' }));
    expect(onRack).toHaveBeenCalledWith('r2');
  });
});

describe('Alerts', () => {
  const placement = (id: string, name: string): Placement => ({
    item: { id, sku: id, name, unit: 'unit', onHand: 4, low: true },
    slots: [],
    low: true,
    unplaced: false,
    overflow: 0,
  });

  it('says all is in place when there is nothing to show', () => {
    render(<Alerts unplaced={[]} low={[]} editing={false} onHighlight={() => {}} onPlace={() => {}} />);
    expect(screen.getByText('הכול במקום')).toBeInTheDocument();
  });

  it('lists low stock with a way to show each on the map', async () => {
    const onHighlight = vi.fn();
    const user = userEvent.setup();
    render(<Alerts unplaced={[]} low={[placement('i9', 'כוס')]} editing={false} onHighlight={onHighlight} onPlace={() => {}} />);
    await user.click(screen.getByRole('button', { name: /כוס/ }));
    expect(onHighlight).toHaveBeenCalledWith('i9');
  });

  it('unplaced stock offers to place it, by opening edit mode when not editing', async () => {
    const onPlace = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<MemoryRouter><Alerts unplaced={[placement('u1', 'מזלג')]} low={[]} editing={false} onHighlight={() => {}} onPlace={onPlace} /></MemoryRouter>);
    await user.click(screen.getByRole('button', { name: 'ערוך ושבץ' }));
    expect(onPlace).toHaveBeenCalled();
    rerender(<MemoryRouter><Alerts unplaced={[placement('u1', 'מזלג')]} low={[]} editing onHighlight={() => {}} onPlace={onPlace} /></MemoryRouter>);
    expect(screen.getByRole('button', { name: 'שבץ' })).toBeInTheDocument();
  });

  it('on a phone there is no way to place products, and long lists are cut with a count', () => {
    const many = Array.from({ length: 14 }, (_, i) => placement(`m${i}`, `מוצר ${i}`));
    render(
      <MemoryRouter>
        <Alerts unplaced={many} low={[]} editing={false} onHighlight={() => {}} onPlace={() => {}} canPlace={false} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('button', { name: 'ערוך ושבץ' })).toBeNull();
    expect(screen.getByText('ועוד 2')).toBeInTheDocument();
  });

  it('unplaced rows without a picker link to the product page', () => {
    render(
      <MemoryRouter>
        <Alerts unplaced={[placement('lnk', 'קישור')]} low={[]} editing={false} onHighlight={() => {}} onPlace={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: /קישור/ })).toHaveAttribute('href', '/items/lnk');
  });
});

describe('CapacityField', () => {
  it('shows the capacity and commits a changed whole number on leaving the field', () => {
    const onChange = vi.fn();
    render(<CapacityField value={10} onChange={onChange} />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '25.6' } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith(26);
  });

  it('an invalid value is flagged and reverted on leaving', () => {
    const onChange = vi.fn();
    render(<CapacityField value={10} onChange={onChange} />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '0' } });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveValue('10');
  });

  it('an unchanged value does not commit', () => {
    const onChange = vi.fn();
    render(<CapacityField value={10} onChange={onChange} />);
    fireEvent.blur(screen.getByRole('textbox'));
    expect(onChange).not.toHaveBeenCalled();
  });
});
