import { describe, expect, it } from 'vitest';
import type { ItemFull } from '@/api/client';
import type { Layout, StockMap } from '@/features/warehouse/model';
import { allocate } from './forklift-plan';
import { palletFactor, palletFactorInDisplay } from './truck-summary';

const item = (display: string, units: [string, string][]) =>
  ({ id: 'i1', display_uom_code: display, base_uom_code: 'unit', units: units.map(([uom_code, factor_to_base]) => ({ uom_code, factor_to_base })) }) as unknown as ItemFull;

// 12 units to a carton, 480 units to a pallet: 40 cartons to a pallet.
const cartons = item('carton', [
  ['unit', '1'],
  ['carton', '12'],
  ['pallet', '480'],
]);

describe('palletFactorInDisplay', () => {
  it('is the pallet in the item\'s display unit, not in its base unit', () => {
    expect(palletFactor(cartons)).toBe(480);
    expect(palletFactorInDisplay(cartons)).toBe(40);
  });

  it('is the base factor when the display unit is the base unit', () => {
    expect(palletFactorInDisplay(item('unit', [['unit', '1'], ['pallet', '10']]))).toBe(10);
  });

  it('is one when the item is shown in pallets', () => {
    expect(palletFactorInDisplay(item('pallet', [['unit', '1'], ['pallet', '10']]))).toBe(1);
  });

  it('is null without a pallet unit', () => {
    expect(palletFactorInDisplay(item('unit', [['unit', '1']]))).toBeNull();
    expect(palletFactorInDisplay(undefined)).toBeNull();
  });
});

describe('shelf allocation of an item counted in cartons', () => {
  const layout = { racks: [{ id: 'r1', zoneId: 'z', code: 'A', x: 0, z: 0, bays: 2, levels: 1, rot: 0, kind: 'rack' }], docks: [], assign: { 'r1/1/1': 'i1' }, width: 10, depth: 10, zones: [], slotCapacity: 1000 } as unknown as Layout;
  // 100 cartons on the shelf: 3 pallets of 40 (the base-unit factor would count 1).
  const stock: StockMap = { 'r1/1/1': { itemId: 'i1', qty: 100, capacity: 1000 } } as StockMap;
  const factor = () => palletFactorInDisplay(cartons);

  it('counts three pallets in a slot of 100 cartons', () => {
    for (const taken of [0, 1, 2]) expect(allocate(layout, stock, factor, new Map([['i1', taken]]), 'i1')).toMatchObject({ rackId: 'r1' });
    expect(allocate(layout, stock, factor, new Map([['i1', 3]]), 'i1')).toBe('staging');
  });

  it('would have run out after one pallet with the unconverted factor', () => {
    expect(allocate(layout, stock, () => palletFactor(cartons), new Map([['i1', 1]]), 'i1')).toBe('staging');
  });
});
