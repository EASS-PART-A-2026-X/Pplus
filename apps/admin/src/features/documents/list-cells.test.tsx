import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { fmtDate, fmtWeekday } from '@/lib/format';
import { DocDate, dayAge, PartnerFilterButton } from './list-cells';

const now = new Date('2026-11-30T10:00:00Z');
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();

describe('dayAge', () => {
  it('reads today and yesterday by name', () => {
    expect(dayAge(daysAgo(0), now)).toBe('היום');
    expect(dayAge(daysAgo(1), now)).toBe('אתמול');
  });

  it('reads the rest of the last week as a weekday', () => {
    expect(dayAge(daysAgo(3), now)).toBe(fmtWeekday(new Date(daysAgo(3))));
  });

  it('then weeks, months and years, with the Hebrew dual forms', () => {
    expect(dayAge(daysAgo(8), now)).toBe('לפני שבוע');
    expect(dayAge(daysAgo(15), now)).toBe('לפני שבועיים');
    expect(dayAge(daysAgo(25), now)).toBe('לפני 3 שבועות');
    expect(dayAge(daysAgo(40), now)).toBe('לפני חודש');
    expect(dayAge(daysAgo(65), now)).toBe('לפני חודשיים');
    expect(dayAge(daysAgo(200), now)).toBe('לפני 6 חודשים');
    expect(dayAge(daysAgo(400), now)).toBe('לפני שנה');
    expect(dayAge(daysAgo(1100), now)).toBe('לפני 3 שנים');
  });

  it('says how far ahead a future date is', () => {
    expect(dayAge(daysAgo(-1), now)).toBe('מחר');
    expect(dayAge(daysAgo(-3), now)).toBe('בעוד 3 ימים');
  });
});

describe('DocDate', () => {
  it('always shows the full date, with how long ago under it', () => {
    const iso = new Date().toISOString();
    render(<DocDate iso={iso} />);
    const time = screen.getByText('היום').closest('time')!;
    expect(time).toHaveAttribute('datetime', iso);
    expect(time).toHaveTextContent(fmtDate(iso));
    expect(screen.getByText('היום').className).toContain('text-ink-3');
  });

  it('a stale draft has its age in amber', () => {
    render(<DocDate iso={new Date(Date.now() - 3 * 86_400_000).toISOString()} stale />);
    expect(document.querySelector('time span:last-child')!.className).toContain('text-signal');
  });
});

describe('PartnerFilterButton', () => {
  it('picks the partner and keeps the click from reaching the row', async () => {
    const onPick = vi.fn();
    const onRow = vi.fn();
    render(
      <div onClick={onRow}>
        <PartnerFilterButton name="פלסטופק" kind="receipt" onPick={onPick} />
      </div>,
    );
    const button = screen.getByRole('button', { name: 'פלסטופק' });
    expect(button).toHaveAttribute('title', 'הצג רק קבלות של פלסטופק');
    await userEvent.setup().click(button);
    expect(onPick).toHaveBeenCalledOnce();
    expect(onRow).not.toHaveBeenCalled();
  });
});
