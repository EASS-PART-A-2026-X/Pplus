import { expect, test } from '@playwright/test';
import {
  breakdown,
  dayKey,
  fmtDate,
  fmtDay,
  fmtNum,
  fmtQty,
  fmtSigned,
  fmtTime,
  fmtWhen,
  linesText,
  movesText,
  num,
  registerUomNames,
  toDateInput,
  unitName,
} from '@/lib/format';

test.describe('num', () => {
  test('parses decimal strings and numbers; anything else is 0', () => {
    expect(num('12.5')).toBe(12.5);
    expect(num(7)).toBe(7);
    expect(num('-3')).toBe(-3);
    for (const v of [null, undefined, '', 'abc', 'Infinity', Number.NaN]) expect(num(v as never)).toBe(0);
  });
});

test.describe('numbers', () => {
  test('he-IL grouping, up to three decimals', () => {
    expect(fmtNum('1234.5678')).toBe('1,234.568');
    expect(fmtNum(0)).toBe('0');
  });
  test('signed values use a real minus sign', () => {
    expect(fmtSigned(5)).toBe('+5');
    expect(fmtSigned(-1500)).toBe('−1,500');
    expect(fmtSigned(0)).toBe('0');
  });
});

test.describe('units', () => {
  test('Hebrew singular, plural and short forms', () => {
    expect(unitName('unit', 1)).toBe('יחידה');
    expect(unitName('unit', 2)).toBe('יח׳');
    expect(unitName('roll', 1)).toBe('גליל');
    expect(unitName('roll', -1)).toBe('גליל');
    expect(unitName('roll', 3)).toBe('גלילים');
    expect(unitName('carton', 5, true)).toBe('קר׳');
    expect(unitName('pallet')).toBe('משטחים');
  });
  test('unknown codes fall back to registered names, then the code', () => {
    expect(unitName('box')).toBe('box');
    registerUomNames({ box: 'קופסה' });
    expect(unitName('box', 4)).toBe('קופסה');
    registerUomNames({});
  });
  test('quantities always carry their unit', () => {
    expect(fmtQty('1240', 'carton')).toBe('1,240 קרטונים');
    expect(fmtQty(1, 'carton')).toBe('1 קרטון');
    expect(fmtQty(30, 'carton', true)).toBe('30 קר׳');
  });
  test('breakdown splits a base quantity largest unit first', () => {
    const units = [
      { uom_code: 'roll', factor_to_base: '1' },
      { uom_code: 'carton', factor_to_base: '10' },
      { uom_code: 'pallet', factor_to_base: '480' },
    ];
    expect(breakdown(604, units)).toEqual([
      { code: 'pallet', qty: 1 },
      { code: 'carton', qty: 12 },
      { code: 'roll', qty: 4 },
    ]);
    expect(breakdown(-25, units)).toEqual([
      { code: 'carton', qty: 2 },
      { code: 'roll', qty: 5 },
    ]);
    expect(breakdown(0, units)).toEqual([]);
  });
});

test.describe('dates (Asia/Jerusalem)', () => {
  // 22:30 UTC on 5 March is 00:30 on 6 March in Israel (UTC+2).
  const late = '2026-03-05T22:30:00Z';
  test('d.M.yyyy with dots, in Israel time', () => {
    expect(fmtDate(late)).toBe('6.3.2026');
    expect(fmtDay(late)).toBe('6.3');
    expect(fmtTime(late)).toBe('00:30');
  });
  test('day keys and date-input values follow the Israeli calendar day', () => {
    expect(dayKey(late)).toBe('2026-03-06');
    expect(toDateInput(late)).toBe('2026-03-06');
    // Summer time (UTC+3).
    expect(dayKey('2026-07-01T21:30:00Z')).toBe('2026-07-02');
  });
  test('relative time only within 24 hours, without ICU’s "(2)"', () => {
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    expect(fmtWhen(ago(10_000))).toBe('עכשיו');
    expect(fmtWhen(ago(5 * 60_000))).toBe('לפני 5 דקות');
    expect(fmtWhen(ago(2 * 3_600_000))).toBe('לפני שעתיים');
    expect(fmtWhen(ago(2 * 3_600_000))).not.toMatch(/\(\d+\)/);
    const old = ago(3 * 86_400_000);
    expect(fmtWhen(old)).toBe(fmtDate(old));
  });
});

test('counts read naturally', () => {
  expect(linesText(1)).toBe('שורה אחת');
  expect(linesText(3)).toBe('3 שורות');
  expect(movesText(1)).toBe('תנועה אחת');
  expect(movesText(12)).toBe('12 תנועות');
});
