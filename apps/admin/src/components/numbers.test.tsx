import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { Delta, UnitQty, UnitToggle, useUnitPref } from './numbers';

const units = [
  { uom_code: 'carton', factor_to_base: '250' },
  { uom_code: 'unit', factor_to_base: '1' },
  { uom_code: 'roll', factor_to_base: '25' },
];

beforeEach(() => localStorage.clear());

describe('Delta', () => {
  it('shows the change with its direction and a spoken equivalent', () => {
    const { container } = render(<Delta current={112} previous={100} vs="מול 30 יום קודמים" />);
    expect(container.querySelector('[data-delta="up"]')).not.toBeNull();
    expect(screen.getByText('▲12%', { selector: 'span[aria-hidden]' })).toBeInTheDocument();
    expect(screen.getByText('עלייה של 12%', { selector: '.sr-only' })).toBeInTheDocument();
    expect(screen.getByText('מול 30 יום קודמים')).toBeInTheDocument();
  });

  it('a fall reads as a decrease', () => {
    render(<Delta current={80} previous={100} />);
    expect(screen.getByText('ירידה של 20%', { selector: '.sr-only' })).toBeInTheDocument();
  });

  it('flat reads as no change, and the colour is neutral', () => {
    const { container } = render(<Delta current={100} previous={100} />);
    expect(screen.getByText('ללא שינוי', { selector: '.sr-only' })).toBeInTheDocument();
    expect(container.querySelector('[data-delta="flat"]')).not.toBeNull();
    expect(container.querySelector('[aria-hidden]')).toHaveClass('text-ink-2');
  });

  it('a new figure with nothing in the previous period is spoken as new', () => {
    render(<Delta current={4} previous={0} />);
    expect(screen.getByText('חדש, לא היה בתקופה הקודמת', { selector: '.sr-only' })).toBeInTheDocument();
  });

  it('colour follows which way is good news', () => {
    const { rerender, container } = render(<Delta current={120} previous={100} good="up" />);
    expect(container.querySelector('[aria-hidden]')).toHaveClass('text-bag');
    rerender(<Delta current={120} previous={100} good="down" />);
    expect(container.querySelector('[aria-hidden]')).toHaveClass('text-danger');
    rerender(<Delta current={120} previous={100} good="none" />);
    expect(container.querySelector('[aria-hidden]')).toHaveClass('text-ink-2');
  });

  it('the tooltip names the previous figure', () => {
    const { container } = render(<Delta current={5} previous={1234} className="x" />);
    expect(container.firstChild).toHaveAttribute('title', 'בתקופה הקודמת: 1,234');
    expect(container.firstChild).toHaveClass('x');
  });
});

describe('useUnitPref', () => {
  it('uses the fallback first, then the remembered unit for that key', () => {
    const { result, unmount } = renderHook(() => useUnitPref('kpi', 'unit', units));
    expect(result.current[0]).toBe('unit');
    act(() => result.current[1]('carton'));
    expect(localStorage.getItem('pplus.unit.kpi')).toBe('carton');
    unmount();
    const again = renderHook(() => useUnitPref('kpi', 'unit', units));
    expect(again.result.current[0]).toBe('carton');
  });

  it('falls back when the remembered unit is not one of the item units', () => {
    localStorage.setItem('pplus.unit.k2', 'pallet');
    const { result } = renderHook(() => useUnitPref('k2', 'unit', units));
    expect(result.current[0]).toBe('unit');
  });

  it('without a unit list the remembered value is used as is', () => {
    localStorage.setItem('pplus.unit.k3', 'pallet');
    const { result } = renderHook(() => useUnitPref('k3', 'unit'));
    expect(result.current[0]).toBe('pallet');
  });

  it('keeps working when storage is blocked', () => {
    const original = Storage.prototype.getItem;
    Storage.prototype.getItem = () => {
      throw new Error('blocked');
    };
    try {
      const { result } = renderHook(() => useUnitPref('k4', 'unit', units));
      expect(result.current[0]).toBe('unit');
    } finally {
      Storage.prototype.getItem = original;
    }
  });
});

describe('UnitToggle', () => {
  it('renders nothing when the item has one unit', () => {
    const { container } = render(<UnitToggle units={[{ uom_code: 'unit', factor_to_base: '1' }]} value="unit" onChange={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the current unit and switches to the next one on click', async () => {
    const onChange = (code: string) => calls.push(code);
    const calls: string[] = [];
    render(<UnitToggle units={units} value="unit" onChange={onChange} className="cls" />);
    const btn = screen.getByRole('button', { name: /יח׳: מוצג ביחידה הזו/ });
    expect(btn).toHaveTextContent('יח׳');
    expect(btn).toHaveClass('cls');
    await userEvent.click(btn);
    expect(calls).toEqual(['roll']);
  });

  it('does not bubble the click to a parent row', async () => {
    const parentClick = { count: 0 };
    render(
      <div onClick={() => parentClick.count++}>
        <UnitToggle units={units} value="carton" onChange={() => {}} />
      </div>,
    );
    await userEvent.click(screen.getByRole('button'));
    expect(parentClick.count).toBe(0);
  });
});

describe('UnitQty', () => {
  it('shows a base quantity converted to the given unit', () => {
    render(<UnitQty qtyBase={500} units={units} unit="carton" />);
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /החלף ל/ })).toHaveTextContent('קר׳'.length ? 'קר׳' : '');
  });

  it('cycles its own unit when uncontrolled, starting from the default', async () => {
    render(<UnitQty qtyBase={250} units={units} defaultUnit="unit" />);
    const btn = screen.getByRole('button', { name: /החלף ל/ });
    await userEvent.click(btn);
    // 250 base units shown in rolls (25 per roll) after one step: the ladder is unit → roll → carton.
    expect(screen.getByText('10')).toBeInTheDocument();
  });

  it('calls onUnitChange when controlled', async () => {
    const seen: string[] = [];
    render(<UnitQty qtyBase={250} units={units} unit="unit" onUnitChange={(c) => seen.push(c)} />);
    await userEvent.click(screen.getByRole('button', { name: /החלף ל/ }));
    expect(seen).toEqual(['roll']);
  });

  it('a single-unit item shows a plain label, not a button', () => {
    const { container } = render(<UnitQty qtyBase={3} units={[{ uom_code: 'unit', factor_to_base: '1' }]} />);
    expect(container.querySelector('button')).toBeNull();
    expect(container).toHaveTextContent('3');
  });

  it('a negative quantity is flagged red', () => {
    const { container } = render(<UnitQty qtyBase={-5} units={[{ uom_code: 'unit', factor_to_base: '1' }]} />);
    // fmtNum keeps a left-to-right mark before the hyphen-minus, so match the digits and sign only.
    expect(container.querySelector('.text-danger')).toHaveTextContent(/-5$/);
  });

  it('defaults to the first unit of the ladder when nothing is given', () => {
    const { container } = render(<UnitQty qtyBase={50} units={units} />);
    expect(container.querySelector('.qty-unit')?.textContent ?? container.textContent).toContain('יח׳');
  });

  it('an empty unit list shows the raw base figure in the default unit', () => {
    const { container } = render(<UnitQty qtyBase={7} units={[]} />);
    expect(container).toHaveTextContent('7');
  });

  it('the long unit name is used when short is off', () => {
    render(<UnitQty qtyBase={250} units={units} unit="carton" short={false} onUnitChange={() => {}} />);
    expect(screen.getByRole('button', { name: /החלף ל/ })).toHaveTextContent('קרטון');
  });
});
