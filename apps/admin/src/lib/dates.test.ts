import { afterEach, describe, expect, it, vi } from 'vitest';
import { addDays, dayEnd, dayStart, datePresets, rangeLabel, todayKey, whenShort } from './dates';

afterEach(() => vi.useRealTimers());

describe('addDays', () => {
  it('adds and subtracts calendar days across month and year boundaries', () => {
    expect(addDays('2026-11-05', 1)).toBe('2026-11-06');
    expect(addDays('2026-11-05', -5)).toBe('2026-10-31');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(addDays('2026-11-05', 0)).toBe('2026-11-05');
  });
});

describe('dayStart / dayEnd', () => {
  it('dayStart is midnight in Israel, winter (+02:00) and summer (+03:00)', () => {
    expect(dayStart('2026-01-15').toISOString()).toBe('2026-01-14T22:00:00.000Z');
    expect(dayStart('2026-07-15').toISOString()).toBe('2026-07-14T21:00:00.000Z');
  });
  it('dayEnd is the last millisecond of that Israel day', () => {
    expect(dayEnd('2026-01-15').toISOString()).toBe('2026-01-15T21:59:59.999Z');
  });
  it('a day that crosses the spring DST switch is 23 hours long', () => {
    const span = dayEnd('2026-03-27').getTime() - dayStart('2026-03-27').getTime();
    expect(span).toBe(23 * 3600_000 - 1);
  });
});

describe('todayKey', () => {
  it('uses the Israel calendar day', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-05T23:30:00Z'));
    expect(todayKey()).toBe('2026-11-06');
  });
});

describe('datePresets', () => {
  it('builds the six presets ending today', () => {
    const p = datePresets('2026-11-15');
    expect(p.map((x) => x.id)).toEqual(['today', 'yesterday', '7d', '30d', 'month', 'prev-month']);
    expect(p.find((x) => x.id === 'today')).toEqual({ id: 'today', label: 'היום', from: '2026-11-15', to: '2026-11-15' });
    expect(p.find((x) => x.id === '7d')).toMatchObject({ from: '2026-11-09', to: '2026-11-15' });
    expect(p.find((x) => x.id === '30d')).toMatchObject({ from: '2026-10-17', to: '2026-11-15' });
    expect(p.find((x) => x.id === 'month')).toMatchObject({ from: '2026-11-01', to: '2026-11-15' });
    expect(p.find((x) => x.id === 'prev-month')).toMatchObject({ from: '2026-10-01', to: '2026-10-31' });
  });
  it('the previous month wraps across a year boundary', () => {
    expect(datePresets('2027-01-10').find((x) => x.id === 'prev-month')).toMatchObject({ from: '2026-12-01', to: '2026-12-31' });
  });
  it('defaults to today', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-05T12:00:00Z'));
    expect(datePresets()[0]).toMatchObject({ from: '2026-11-05', to: '2026-11-05' });
  });
});

describe('rangeLabel', () => {
  const today = '2026-11-15';
  it('names a preset that matches the range', () => {
    expect(rangeLabel('2026-11-15', '2026-11-15', today)).toBe('היום');
    expect(rangeLabel('2026-11-09', '2026-11-15', today)).toBe('7 ימים');
  });
  it('spells out custom ranges with dates', () => {
    expect(rangeLabel('2026-11-01', '2026-11-05', today)).toBe('1.11.2026 – 5.11.2026');
    expect(rangeLabel('2026-11-03', '2026-11-03', today)).toBe('3.11.2026');
  });
  it('handles open-ended and empty ranges', () => {
    expect(rangeLabel('2026-11-01', '', today)).toBe('מ־1.11.2026');
    expect(rangeLabel('', '2026-11-05', today)).toBe('עד 5.11.2026');
    expect(rangeLabel('', '', today)).toBe('');
  });
});

describe('whenShort', () => {
  const now = new Date('2026-11-05T12:00:00Z');
  it('is today, yesterday, or the day number', () => {
    expect(whenShort(new Date('2026-11-05T09:10:00Z'), now)).toMatch(/^היום \d{2}:\d{2}$/);
    expect(whenShort(new Date('2026-11-04T14:40:00Z'), now)).toMatch(/^אתמול \d{2}:\d{2}$/);
    expect(whenShort(new Date('2026-11-03T14:40:00Z'), now)).toBe('3.11 16:40');
  });
  it('accepts epoch milliseconds', () => {
    expect(whenShort(new Date('2026-11-05T09:10:00Z').getTime(), now)).toMatch(/^היום/);
  });
});
