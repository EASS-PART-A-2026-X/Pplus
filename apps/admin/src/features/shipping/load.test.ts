import { describe, expect, it } from 'vitest';
import { autoSplit, loadOf, loadState, palletGrid, palletSlots, palletSpots, palletsFor, plateOk } from './load';

describe('pallet spots', () => {
  it.each([
    [4.8, 2.36, 8],
    [3.66, 1.92, 6],
    [6.51, 2.4, 16],
    [1.5, 1.2, 1],
    [1, 0.7, 0],
  ])('%s × %s m holds %s', (l, w, n) => expect(palletSpots(l, w)).toBe(n));

  it('picks the orientation with more spots', () => {
    expect(palletGrid(4.8, 2.36)).toEqual({ cols: 4, rows: 2, along: true });
    expect(palletGrid(6.51, 2.4)).toEqual({ cols: 8, rows: 2, along: false });
  });
});

describe('load', () => {
  it('rounds a part pallet up to a whole spot', () => {
    expect(palletsFor(1000, 1000)).toBe(1);
    expect(palletsFor(1001, 1000)).toBe(2);
    expect(palletsFor(50, null)).toBe(0);
    expect(palletsFor(0, 10)).toBe(0);
  });

  it('adds weight and counts unknown weights once', () => {
    const l = loadOf([
      { itemId: 'a', qtyBase: 2000, netWeightG: 40, palletFactor: 1000 },
      { itemId: 'b', qtyBase: 10, netWeightG: null, palletFactor: 1000 },
      { itemId: 'b', qtyBase: 10, netWeightG: null, palletFactor: 1000 },
    ]);
    expect(l).toEqual({ weightKg: 80, pallets: 4, unknownWeight: ['b'] });
  });

  it('colours the gauge', () => {
    expect(loadState(50, 100)).toBe('ok');
    expect(loadState(95, 100)).toBe('near');
    expect(loadState(101, 100)).toBe('over');
    expect(loadState(1, 0)).toBe('over');
    expect(loadState(0, 0)).toBe('ok');
  });
});

describe('pallet slots', () => {
  it('fills spots in line order and marks what does not fit', () => {
    const s = palletSlots(
      [
        { key: 'l1', itemId: 'a', qtyBase: 1500, palletFactor: 1000 },
        { key: 'l2', itemId: 'b', qtyBase: 10, palletFactor: null },
      ],
      1,
    );
    expect(s).toEqual([
      { itemId: 'a', lineKey: 'l1', fill: 1, spot: 0 },
      { itemId: 'a', lineKey: 'l1', fill: 0.5, spot: null },
    ]);
  });
});

describe('auto split', () => {
  it('fills the first truck to its payload and puts the rest on the next', () => {
    const out = autoSplit(
      [{ itemId: 'a', qtyBase: 3000, netWeightG: 40, palletFactor: 1000 }], // 3 pallets of 40 kg
      [
        { id: 'van', payloadKg: 80, spots: 6 },
        { id: 'truck', payloadKg: 3000, spots: 8 },
      ],
    );
    expect(out).toEqual([
      { vehicleId: 'van', itemId: 'a', qtyBase: 2000 },
      { vehicleId: 'truck', itemId: 'a', qtyBase: 1000 },
    ]);
  });

  it('leaves what fits nowhere on the last truck', () => {
    const out = autoSplit([{ itemId: 'a', qtyBase: 3000, netWeightG: null, palletFactor: 1000 }], [{ id: 't', payloadKg: 10, spots: 1 }]);
    expect(out).toEqual([
      { vehicleId: 't', itemId: 'a', qtyBase: 1000 },
      { vehicleId: 't', itemId: 'a', qtyBase: 2000 },
    ]);
  });
});

it('checks Israeli plates', () => {
  expect(plateOk('12-345-67')).toBe(true);
  expect(plateOk('123-45-678')).toBe(true);
  expect(plateOk('1234567')).toBe(false);
  // Only the two real formats: 7 digits as 2-3-2, 8 digits as 3-2-3.
  expect(plateOk('12-34-56')).toBe(false);
  expect(plateOk('123-456-789')).toBe(false);
  expect(plateOk('12-345-678')).toBe(false);
  expect(plateOk(' 12-345-67 ')).toBe(true);
});
