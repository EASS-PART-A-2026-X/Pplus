import { expect, test } from '@playwright/test';
import {
  divQty,
  incQty,
  isPositiveQty,
  israelDayEnd,
  israelDayStart,
  matchPreset,
  presetRange,
  rangeText,
  ScanDetector,
} from '@/features/documents/logic';

test.describe('decimal-string quantities', () => {
  test('incQty adds exactly and normalises', () => {
    expect(incQty('50')).toBe('51');
    expect(incQty('')).toBe('1');
    expect(incQty('2.5')).toBe('3.5');
    expect(incQty('0.1', '0.2')).toBe('0.3');
    expect(incQty('04', '0')).toBe('4');
    expect(incQty('4.', '0')).toBe('4');
    expect(incQty('0.50', '0')).toBe('0.5');
    expect(incQty('9200', '1000')).toBe('10200');
  });

  test('divQty divides base by factor, 4 places', () => {
    expect(divQty('1500', '30')).toBe('50');
    expect(divQty('100', '3')).toBe('33.3333');
    expect(divQty('2.5', '0.5')).toBe('5');
    expect(divQty('-10', '1')).toBe('-10');
    expect(divQty('1', '0')).toBe('');
  });

  test('isPositiveQty', () => {
    expect(isPositiveQty('1')).toBe(true);
    expect(isPositiveQty('0.01')).toBe(true);
    expect(isPositiveQty('0')).toBe(false);
    expect(isPositiveQty('')).toBe(false);
    expect(isPositiveQty('.')).toBe(false);
    expect(isPositiveQty('1a')).toBe(false);
  });
});

test.describe('Israel-day ranges', () => {
  test('day boundaries follow daylight saving time', () => {
    expect(israelDayStart('2026-01-15')).toBe('2026-01-14T22:00:00.000Z');
    expect(israelDayStart('2026-07-15')).toBe('2026-07-14T21:00:00.000Z');
    expect(israelDayEnd('2026-01-15')).toBe('2026-01-15T21:59:59.999Z');
    expect(israelDayEnd('2026-12-31')).toBe('2026-12-31T21:59:59.999Z');
  });

  test('presets and their names', () => {
    const now = new Date('2026-11-21T10:00:00Z');
    expect(presetRange('today', now)).toEqual(['2026-11-21', '2026-11-21']);
    expect(presetRange('7d', now)).toEqual(['2026-11-15', '2026-11-21']);
    expect(presetRange('month', now)).toEqual(['2026-11-01', '2026-11-21']);
    expect(presetRange('prev-month', now)).toEqual(['2026-10-01', '2026-10-31']);
    expect(presetRange('prev-month', new Date('2026-01-10T10:00:00Z'))).toEqual(['2025-12-01', '2025-12-31']);
    expect(matchPreset('2026-11-01', '2026-11-21', now)).toBe('month');
    expect(matchPreset('2026-11-02', '2026-11-21', now)).toBeNull();
    expect(rangeText('2026-11-01', '2026-11-21')).toBe('1.11.2026–21.11.2026');
    expect(rangeText('2026-11-01')).toBe('מ-1.11.2026');
  });
});

test.describe('ScanDetector', () => {
  const feed = (d: ScanDetector, text: string, start: number, gap: number) => {
    let t = start;
    for (const ch of text) {
      d.key(ch, t);
      t += gap;
    }
    return d.key('Enter', t);
  };

  test('a fast burst ending in Enter is a scan', () => {
    expect(feed(new ScanDetector(), '7290000000024', 0, 5)).toBe('7290000000024');
  });

  test('typing at human speed is not', () => {
    expect(feed(new ScanDetector(), '7290000000024', 0, 120)).toBeNull();
  });

  test('too short, or a slow Enter, is not', () => {
    expect(feed(new ScanDetector(), '123', 0, 5)).toBeNull();
    const d = new ScanDetector();
    '7290000000024'.split('').forEach((c, i) => d.key(c, i * 5));
    expect(d.key('Enter', 2000)).toBeNull();
  });

  test('a pause starts a new burst; a lone Enter is nothing', () => {
    const d = new ScanDetector();
    d.key('1', 0);
    d.key('2', 5);
    expect(d.isBurstStart(1000)).toBe(true);
    expect(feed(d, '7290000000017', 1000, 4)).toBe('7290000000017');
    expect(d.key('Enter', 3000)).toBeNull();
  });
});
