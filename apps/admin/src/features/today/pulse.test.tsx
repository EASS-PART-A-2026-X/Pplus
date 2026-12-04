import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Move } from '@/api/client';
import { renderAt } from '@/test/render';
import { addDays, todayKey } from '@/lib/dates';
import { Pulse } from './pulse';

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

let seq = 0;
const move = (kind: string, daysAgo: number, doc = `d${++seq}`, number = `X-${seq}`): Move =>
  ({
    id: `m${++seq}`,
    item_id: 'i',
    document_id: doc,
    document_kind: kind,
    document_number: number,
    line_id: `l${seq}`,
    occurred_at: ago(daysAgo),
    location_from_id: 'a',
    location_to_id: 'b',
    qty_base: '1',
    qty_display: '1',
    uom_code: 'unit',
    reason_code: null,
    reverses_move_id: null,
  }) as unknown as Move;

describe('Pulse', () => {
  it('totals each kind in the window, counts a document once, and compares with the 30 days before', () => {
    const moves = [
      move('shipment', 2, 'S1', 'SHP-1'),
      move('shipment', 2, 'S1', 'SHP-1'), // a second line of the same document
      move('shipment', 5, 'S2', 'SHP-2'),
      move('shipment', 40, 'S0', 'SHP-0'),
      move('receipt', 1, 'R1', 'RCT-1'),
    ];
    renderAt('/today', <Pulse moves={moves} />);
    const ship = screen.getByTestId('pulse-total-shipment');
    expect(ship).toHaveTextContent('2');
    expect(ship).toHaveTextContent('▲100%');
    expect(ship).toHaveAttribute('href', `/moves?kind=shipment&from=${addDays(todayKey(), -29)}&to=${todayKey()}`);
    expect(screen.getByTestId('pulse-total-receipt')).toHaveTextContent('חדש');
    // Nothing in either window: a dash, not "no change".
    expect(screen.getByTestId('pulse-total-adjustment')).toHaveTextContent('—');
    expect(screen.getByTestId('pulse-vs')).toHaveTextContent('השינוי לעומת 30 הימים שלפניהם');
  });

  it('draws the 30 days as a calendar, one dot per document, each day named for a screen reader', () => {
    renderAt('/today', <Pulse moves={[move('receipt', 1, 'R1', 'RCT-1'), move('shipment', 1, 'S1', 'SHP-1')]} />);
    const cal = screen.getByRole('group', { name: 'פעילות לפי יום' });
    const days = within(cal).getAllByRole('link');
    expect(days).toHaveLength(30);
    const yesterday = cal.querySelector(`a[data-day="${addDays(todayKey(), -1)}"]`)!;
    expect(yesterday).toHaveAttribute('data-count', '2');
    expect(yesterday.getAttribute('aria-label')).toMatch(/משלוח אחד, קבלה אחת$/);
    expect(yesterday).toHaveAttribute('href', `/moves?from=${addDays(todayKey(), -1)}&to=${addDays(todayKey(), -1)}`);
    // Only today is in the tab order; the rest are reached with the arrows.
    expect(days.filter((d) => d.getAttribute('tabindex') === '0')).toHaveLength(1);
    expect(days[days.length - 1]).toHaveAttribute('tabindex', '0');
  });

  it('the arrows walk the days (right is earlier in RTL) and show the day in a tooltip', async () => {
    const user = userEvent.setup();
    renderAt('/today', <Pulse moves={[move('receipt', 1, 'R1', 'RCT-1')]} />);
    const cal = screen.getByRole('group', { name: 'פעילות לפי יום' });
    const today = cal.querySelector<HTMLAnchorElement>(`a[data-day="${todayKey()}"]`)!;
    act(() => today.focus());
    expect(await screen.findByRole('tooltip')).toHaveTextContent('לא נרשמו מסמכים');
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toHaveAttribute('data-day', addDays(todayKey(), -1));
    expect(screen.getByRole('tooltip')).toHaveTextContent('קבלה אחת');
    expect(screen.getByRole('tooltip')).toHaveTextContent('RCT-1');
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toHaveAttribute('data-day', addDays(todayKey(), -8));
    await user.keyboard('{Home}');
    expect(document.activeElement).toHaveAttribute('data-day', addDays(todayKey(), -29));
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toHaveAttribute('data-day', addDays(todayKey(), -29));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('a new business sees an empty calendar with a line on what will appear there', () => {
    renderAt('/today', <Pulse moves={[]} />);
    expect(screen.getByTestId('pulse-vs')).toHaveTextContent('עוד לא נרשמו מסמכים בתקופה');
    expect(screen.getByTestId('pulse-total-shipment')).toHaveTextContent('0');
  });

  it('a one-line legend under the calendar names the dot colours and the shaded days', () => {
    renderAt('/today', <Pulse moves={[]} />);
    const legend = screen.getByTestId('pulse-legend');
    expect(legend).toHaveTextContent('קבלה');
    expect(legend).toHaveTextContent('משלוח');
    expect(legend).toHaveTextContent('התאמה');
    expect(legend).toHaveTextContent('יום עם פעילות');
  });
});
