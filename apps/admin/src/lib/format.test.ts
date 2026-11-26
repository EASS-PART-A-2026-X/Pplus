import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  breakdown,
  convertQty,
  dayKey,
  fmtDate,
  fmtDateTime,
  fmtDay,
  fmtDelta,
  fmtCells,
  fmtMoney,
  fmtNum,
  fmtNum1,
  fmtQty,
  fmtQtyIn,
  fmtSigned,
  fmtTime,
  fmtWeekday,
  fmtWhen,
  linesText,
  movesText,
  nextUnit,
  num,
  pctChange,
  registerUomNames,
  toDateInput,
  unitLadder,
  unitName,
} from './format';

afterEach(() => {
  registerUomNames({});
  vi.useRealTimers();
});

describe('num', () => {
  it('maps empty values to 0 and parses numeric strings', () => {
    expect(num(null)).toBe(0);
    expect(num(undefined)).toBe(0);
    expect(num('')).toBe(0);
    expect(num('12.5')).toBe(12.5);
    expect(num(7)).toBe(7);
  });
  it('maps non-finite values to 0 instead of leaking NaN or Infinity', () => {
    expect(num('abc')).toBe(0);
    expect(num(Number.POSITIVE_INFINITY)).toBe(0);
    expect(num(Number.NaN)).toBe(0);
  });
});

describe('number formatting', () => {
  it('formats he-IL thousands and caps decimals at three', () => {
    expect(fmtNum(1240)).toBe('1,240');
    expect(fmtNum('1234.56789')).toBe('1,234.568');
    expect(fmtNum(null)).toBe('0');
  });
  it('one-decimal formatter keeps one fraction digit', () => {
    expect(fmtNum1(2.25)).toMatch(/^2\.[23]$/);
    expect(fmtNum1(10)).toBe('10');
  });
  it('money is ILS with two decimals', () => {
    const out = fmtMoney('1234.5');
    expect(out).toContain('1,234.50');
    expect(out).toMatch(/₪|ILS/);
    expect(fmtMoney('')).toContain('0.00');
  });
  it('signed values use a true minus sign and an explicit plus', () => {
    expect(fmtSigned(5)).toBe('+5');
    expect(fmtSigned(-5)).toBe('−5');
    expect(fmtSigned(0)).toBe('0');
    expect(fmtSigned(-1500)).toBe('−1,500');
  });
});

describe('unitName', () => {
  it('uses the singular for exactly one (either sign) and the plural otherwise', () => {
    expect(unitName('carton', 1)).toBe('קרטון');
    expect(unitName('carton', 2)).toBe('קרטונים');
    expect(unitName('carton', -1)).toBe('קרטון');
    expect(unitName('roll', 0)).toBe('גלילים');
  });
  it('defaults to a plural quantity when none is given', () => {
    expect(unitName('unit')).toBe('יח׳');
  });
  it('short form ignores quantity', () => {
    expect(unitName('roll', 10, true)).toBe('גל׳');
    expect(unitName('pallet', 1, true)).toBe('מש׳');
    expect(unitName('kg', 1, true)).toBe('ק״ג');
  });
  it('falls back to registered custom names, then to the raw code', () => {
    registerUomNames({ bag: 'שקית' });
    expect(unitName('bag')).toBe('שקית');
    expect(unitName('mystery-code')).toBe('mystery-code');
  });
});

describe('fmtQty', () => {
  it('shows the quantity with its unit', () => {
    expect(fmtQty(1, 'carton')).toBe('1 קרטון');
    expect(fmtQty(1240, 'carton')).toBe('1,240 קרטונים');
    expect(fmtQty(3, 'roll', true)).toBe('3 גל׳');
  });
});

describe('breakdown', () => {
  const units = [
    { uom_code: 'unit', factor_to_base: '1' },
    { uom_code: 'roll', factor_to_base: '25' },
    { uom_code: 'carton', factor_to_base: '250' },
  ];
  it('splits a base quantity largest unit first', () => {
    expect(breakdown(604, units)).toEqual([
      { code: 'carton', qty: 2 },
      { code: 'roll', qty: 4 },
      { code: 'unit', qty: 4 },
    ]);
  });
  it('omits zero parts and returns nothing for zero', () => {
    expect(breakdown(0, units)).toEqual([]);
    expect(breakdown(25, units)).toEqual([{ code: 'roll', qty: 1 }]);
  });
  it('uses the absolute quantity, so negative stock still breaks down', () => {
    expect(breakdown(-25, units)).toEqual([{ code: 'roll', qty: 1 }]);
  });
  it('skips broken factors and does not mutate its input', () => {
    const before = JSON.stringify(units);
    expect(breakdown(10, [{ uom_code: 'x', factor_to_base: '0' }, ...units])).toEqual([{ code: 'unit', qty: 10 }]);
    expect(JSON.stringify(units)).toBe(before);
  });
});

describe('dates and times in Israel time', () => {
  // 2026-11-05 14:30 UTC is 16:30 in Israel (winter, UTC+2).
  const iso = '2026-11-05T14:30:00Z';
  it('fmtDate is d.M.yyyy with dots', () => {
    expect(fmtDate(iso)).toBe('5.11.2026');
    expect(fmtDate(new Date(iso))).toBe('5.11.2026');
  });
  it('fmtDay is d.M without the year', () => {
    expect(fmtDay(iso)).toBe('5.11');
  });
  it('fmtTime is 24h Israel time', () => {
    expect(fmtTime(iso)).toBe('16:30');
  });
  it('fmtDateTime joins date and time', () => {
    expect(fmtDateTime(iso)).toBe('5.11.2026 16:30');
  });
  it('fmtWeekday names the day in Hebrew', () => {
    expect(fmtWeekday(new Date(iso))).toMatch(/^יום /);
  });
  it('dayKey and toDateInput give the Israel calendar day, not the UTC day', () => {
    // 2026-11-05 23:30 UTC is already 6 Nov in Israel.
    expect(dayKey('2026-11-05T23:30:00Z')).toBe('2026-11-06');
    expect(toDateInput('2026-11-05T23:30:00Z')).toBe('2026-11-06');
    expect(dayKey(new Date(iso))).toBe('2026-11-05');
  });
});

describe('fmtWhen', () => {
  const NOW = new Date('2026-11-05T12:00:00Z').getTime();
  const at = (ms: number) => new Date(NOW + ms).toISOString();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  it('says "now" within a minute, on either side', () => {
    expect(fmtWhen(at(30_000))).toBe('עכשיו');
    expect(fmtWhen(at(-30_000))).toBe('עכשיו');
  });
  it('uses minutes and hours relatively, without the bracketed count', () => {
    const minutes = fmtWhen(at(-5 * 60_000));
    const hours = fmtWhen(at(-2 * 3600_000));
    for (const s of [minutes, hours]) {
      expect(s).not.toMatch(/\(\d+\)/);
      expect(s).toMatch(/[֐-׿]/);
    }
  });
  it('falls back to the absolute date after 24 hours', () => {
    expect(fmtWhen(at(-2 * 86400_000))).toBe('3.11.2026');
  });
});

describe('pluralised counts', () => {
  it('linesText and movesText handle the singular and the plural', () => {
    expect(linesText(1)).toBe('שורה אחת');
    expect(linesText(3)).toBe('3 שורות');
    expect(linesText(0)).toBe('0 שורות');
    expect(movesText(1)).toBe('תנועה אחת');
    expect(movesText(2)).toBe('2 תנועות');
  });
});

describe('pctChange and fmtDelta', () => {
  it('pctChange is the percent change, null without a usable base', () => {
    expect(pctChange(112, 100)).toBeCloseTo(12);
    expect(pctChange(50, 100)).toBe(-50);
    expect(pctChange(5, 0)).toBeNull();
    expect(pctChange(Number.NaN, 10)).toBeNull();
    expect(pctChange(10, Number.POSITIVE_INFINITY)).toBeNull();
  });
  it('uses the absolute value of a negative base', () => {
    expect(pctChange(-5, -10)).toBeCloseTo(50);
  });
  it('shows ▲/▼ with a percent, one decimal under 10%', () => {
    expect(fmtDelta(112, 100)).toMatchObject({ dir: 'up', text: '▲12%' });
    expect(fmtDelta(92, 100)).toMatchObject({ dir: 'down', text: '▼8%' });
    expect(fmtDelta(102.5, 100)).toMatchObject({ dir: 'up', text: '▲2.5%' });
    expect(fmtDelta(300, 100)).toMatchObject({ dir: 'up', text: '▲200%' });
  });
  it('is flat when unchanged or when the change rounds to zero', () => {
    expect(fmtDelta(100, 100)).toMatchObject({ dir: 'flat', text: 'ללא שינוי' });
    expect(fmtDelta(100.01, 100)).toMatchObject({ dir: 'flat', text: 'ללא שינוי' });
    expect(fmtDelta(0, 0)).toMatchObject({ dir: 'flat', text: 'ללא שינוי' });
  });
  it('is "new" when nothing existed in the previous period, and a bare down figure when it falls to nothing', () => {
    expect(fmtDelta(4, 0)).toMatchObject({ dir: 'up', pct: null, text: 'חדש' });
    expect(fmtDelta(-3, 0)).toMatchObject({ dir: 'down', pct: null, text: '▼3' });
    expect(fmtDelta(0, 4)).toMatchObject({ dir: 'down', pct: -100, text: '▼100%' });
  });
});

describe('units and conversion', () => {
  const units = [
    { uom_code: 'carton', factor_to_base: '250' },
    { uom_code: 'unit', factor_to_base: '1' },
    { uom_code: 'roll', factor_to_base: '25' },
  ];
  it('convertQty divides by the factor and falls back to the base figure', () => {
    expect(convertQty(500, '25')).toBe(20);
    expect(convertQty(500, '0')).toBe(500);
    expect(convertQty(500, 'x')).toBe(500);
    expect(convertQty(500, 250)).toBe(2);
  });
  it('unitLadder is smallest first, dropping broken factors and duplicates', () => {
    const withNoise = [...units, { uom_code: 'roll', factor_to_base: '25' }, { uom_code: 'x', factor_to_base: '0' }];
    expect(unitLadder(withNoise).map((u) => u.uom_code)).toEqual(['unit', 'roll', 'carton']);
    expect(unitLadder([])).toEqual([]);
  });
  it('nextUnit cycles through the ladder and tolerates unknown units', () => {
    expect(nextUnit(units, 'unit')).toBe('roll');
    expect(nextUnit(units, 'roll')).toBe('carton');
    expect(nextUnit(units, 'carton')).toBe('unit');
    expect(nextUnit(units, 'pallet')).toBe('unit');
    expect(nextUnit([], 'unit')).toBe('unit');
  });
  it('fmtQtyIn converts a base quantity into the chosen unit', () => {
    expect(fmtQtyIn(500, units, 'carton')).toBe('2 קרטונים');
    expect(fmtQtyIn(250, units, 'carton')).toBe('1 קרטון');
    expect(fmtQtyIn(100, units, 'carton')).toBe('0.4 קרטונים');
    expect(fmtQtyIn(100, units, 'unknown')).toBe('100 unknown');
    expect(fmtQtyIn(100, units, 'roll', true)).toBe('4 גל׳');
  });
});

describe('fmtCells', () => {
  it('says "תא אחד" for one and "N תאים" otherwise', () => {
    expect(fmtCells(1)).toBe('תא אחד');
    expect(fmtCells(0)).toBe('0 תאים');
    expect(fmtCells(2)).toBe('2 תאים');
    expect(fmtCells(1234)).toBe('1,234 תאים');
  });
});
