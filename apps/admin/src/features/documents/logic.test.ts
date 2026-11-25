import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  divQty,
  incQty,
  israelDayEnd,
  israelDayStart,
  isPositiveQty,
  matchPreset,
  presetRange,
  rangeText,
  RANGE_LABEL,
  ScanDetector,
} from './logic';

describe('incQty (exact decimal strings)', () => {
  it('adds one by default and keeps the scale of the input', () => {
    expect(incQty('50')).toBe('51');
    expect(incQty('2.5')).toBe('3.5');
    expect(incQty('0.25', '0.25')).toBe('0.5');
  });
  it('an empty or malformed quantity starts from zero', () => {
    expect(incQty('')).toBe('1');
    expect(incQty('.')).toBe('1');
    expect(incQty('abc')).toBe('1');
  });
  it('a custom step can be any decimal', () => {
    expect(incQty('10', '0.5')).toBe('10.5');
  });
  it('the sum is exact where floats are not (0.1 + 0.2)', () => {
    expect(incQty('0.1', '0.2')).toBe('0.3');
  });
  it('can go negative', () => {
    expect(incQty('1', '-3')).toBe('-2');
  });
});

describe('divQty (base ÷ factor, four places)', () => {
  it('divides exactly when the result is whole', () => {
    expect(divQty('1500', '30')).toBe('50');
    expect(divQty('500', '250')).toBe('2');
  });
  it('rounds to four places, half up', () => {
    expect(divQty('100', '3')).toBe('33.3333');
    expect(divQty('2', '3')).toBe('0.6667');
    expect(divQty('1', '8', 2)).toBe('0.13');
  });
  it('keeps the sign only when the operands differ in sign', () => {
    expect(divQty('-500', '250')).toBe('-2');
    expect(divQty('-500', '-250')).toBe('2');
  });
  it('a zero factor or malformed input gives an empty string', () => {
    expect(divQty('10', '0')).toBe('');
    expect(divQty('x', '2')).toBe('');
    expect(divQty('10', '')).toBe('');
  });
  it('a zero result stays zero (no negative zero)', () => {
    expect(divQty('0', '-5')).toBe('0');
  });
});

describe('isPositiveQty', () => {
  it('accepts decimals with a non-zero digit', () => {
    expect(isPositiveQty('2')).toBe(true);
    expect(isPositiveQty('0.5')).toBe(true);
  });
  it('rejects zero, empty, dot-only and signed values', () => {
    expect(isPositiveQty('0')).toBe(false);
    expect(isPositiveQty('0.00')).toBe(false);
    expect(isPositiveQty('')).toBe(false);
    expect(isPositiveQty('.')).toBe(false);
    expect(isPositiveQty('-2')).toBe(false);
  });
});

describe('Israel day instants', () => {
  it('israelDayStart is midnight in Israel as an ISO instant (winter and summer)', () => {
    expect(israelDayStart('2026-01-15')).toBe('2026-01-14T22:00:00.000Z');
    expect(israelDayStart('2026-07-15')).toBe('2026-07-14T21:00:00.000Z');
  });
  it('israelDayEnd is the last millisecond of that day', () => {
    expect(israelDayEnd('2026-01-15')).toBe('2026-01-15T21:59:59.999Z');
  });
  it('a day end at the year boundary stays inside its own day', () => {
    expect(israelDayEnd('2026-12-31')).toBe('2026-12-31T21:59:59.999Z');
  });
});

describe('presets', () => {
  const now = new Date('2026-11-15T12:00:00Z');
  it('computes each preset as an inclusive [from, to] pair in Israel days', () => {
    expect(presetRange('today', now)).toEqual(['2026-11-15', '2026-11-15']);
    expect(presetRange('7d', now)).toEqual(['2026-11-09', '2026-11-15']);
    expect(presetRange('month', now)).toEqual(['2026-11-01', '2026-11-15']);
    expect(presetRange('prev-month', now)).toEqual(['2026-10-01', '2026-10-31']);
  });
  it('the previous month wraps back across a year boundary', () => {
    expect(presetRange('prev-month', new Date('2027-01-05T12:00:00Z'))).toEqual(['2026-12-01', '2026-12-31']);
  });
  it('matchPreset recognises a range that equals a preset, else null', () => {
    expect(matchPreset('2026-11-09', '2026-11-15', now)).toBe('7d');
    expect(matchPreset('2026-11-01', '2026-11-03', now)).toBeNull();
    expect(matchPreset(undefined, undefined, now)).toBeNull();
  });
  it('labels every preset in Hebrew', () => {
    expect(Object.values(RANGE_LABEL)).toEqual(['היום', '7 ימים', 'החודש', 'החודש הקודם']);
  });
});

describe('rangeText', () => {
  it('formats a single day, a range, and open ends', () => {
    expect(rangeText('2026-11-01', '2026-11-01')).toBe('1.11.2026');
    expect(rangeText('2026-11-01', '2026-11-21')).toBe('1.11.2026–21.11.2026');
    expect(rangeText('2026-11-01')).toBe('מ-1.11.2026');
    expect(rangeText(undefined, '2026-11-21')).toBe('עד 21.11.2026');
    expect(rangeText()).toBe('');
  });
});

describe('ScanDetector', () => {
  it('a fast burst ending in Enter is a barcode', () => {
    const d = new ScanDetector();
    let t = 1000;
    for (const ch of '7290000011111') {
      d.key(ch, t);
      t += 5;
    }
    expect(d.key('Enter', t)).toBe('7290000011111');
  });

  it('slow typing is not a barcode', () => {
    const d = new ScanDetector();
    let t = 0;
    for (const ch of 'ABCDEF') {
      d.key(ch, t);
      t += 400;
    }
    expect(d.key('Enter', t)).toBeNull();
  });

  it('a burst shorter than the minimum length is ignored', () => {
    const d = new ScanDetector({ minLength: 6 });
    d.key('1', 0);
    d.key('2', 5);
    expect(d.key('Enter', 10)).toBeNull();
  });

  it('a non-code character inside the burst is refused', () => {
    const d = new ScanDetector();
    let t = 0;
    for (const ch of 'AB CDEF') {
      d.key(ch, t);
      t += 3;
    }
    expect(d.key('Enter', t)).toBeNull();
  });

  it('a non-character key (Shift, Tab) resets the burst', () => {
    const d = new ScanDetector();
    d.key('1', 0);
    d.key('Shift', 2);
    expect(d.pending).toBe(0);
  });

  it('a pause longer than the gap starts a new burst, and the pending length is visible', () => {
    const d = new ScanDetector();
    d.key('a', 0);
    d.key('b', 5);
    expect(d.pending).toBe(2);
    expect(d.isBurstStart(1000)).toBe(true);
    expect(d.isBurstStart(10)).toBe(false);
  });

  it('a late Enter after a slow tail is not a scan', () => {
    const d = new ScanDetector({ minLength: 3, maxEnterGapMs: 150 });
    d.key('1', 0);
    d.key('2', 3);
    d.key('3', 6);
    expect(d.key('Enter', 1000)).toBeNull();
  });

  it('reset clears everything', () => {
    const d = new ScanDetector();
    d.key('x', 0);
    d.reset();
    expect(d.pending).toBe(0);
  });

  it('custom thresholds are honoured', () => {
    const d = new ScanDetector({ minLength: 2, maxAvgGapMs: 100, maxEnterGapMs: 500 });
    d.key('1', 0);
    d.key('2', 50);
    expect(d.key('Enter', 300)).toBe('12');
  });
});

describe('ScanDetector with fake timers guard', () => {
  afterEach(() => vi.useRealTimers());
  it('works with an injected clock only (no timers involved)', () => {
    vi.useFakeTimers();
    const d = new ScanDetector();
    d.key('1', Date.now());
    expect(d.pending).toBe(1);
  });
});
