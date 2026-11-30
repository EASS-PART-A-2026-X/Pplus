import { describe, expect, it } from 'vitest';
import type { ItemFull } from '@/api/client';
import type { Line } from '@/features/documents/lines';
import type { VehicleSpec } from './load';
import { badgeText, overweightSpots, truckSlots, truckSpec } from './yard-trucks';

const vehicle: VehicleSpec = { id: 'v1', name: 'משאית', plate: '1', kind: 'medium', payloadKg: 25, length: 2.4, width: 0.8, height: 2, driver: null, active: true };
const item = (id: string, over: Record<string, unknown> = {}) =>
  ({ id, sku: `S-${id}`, name_he: id, spec: { net_weight_g: '1000' }, units: [{ uom_code: 'unit', factor_to_base: '1' }, { uom_code: 'pallet', factor_to_base: '10' }], ...over }) as unknown as ItemFull;
const units = new Map([['a', item('a')], ['b', item('b', { units: [{ uom_code: 'unit', factor_to_base: '1' }] })]]);
const line = (key: string, itemId: string, qty: string, uom: string): Line => ({ key, item_id: itemId, qty, uom_code: uom, sign: 1, expected: '', note: '', vehicle_id: 'v1' });

describe('truckSlots', () => {
  it('gives every pallet a stable id: the line and its place in the line', () => {
    const slots = truckSlots(vehicle, [line('k1', 'a', '2', 'pallet'), line('k2', 'b', '5', 'unit')], units);
    expect(slots.map((s) => s.id)).toEqual(['k1:0', 'k1:1', 'k2:0']);
    // Full pallets first, in line order; the part-pallet stack of an item without a pallet unit after them
    // (this truck has two spots, so that stack has none).
    expect(slots.map((s) => s.spot)).toEqual([0, 1, null]);
  });

  it('a pallet with no spot left is an overflow (spot null)', () => {
    const slots = truckSlots(vehicle, [line('k1', 'a', '3', 'pallet')], units);
    expect(slots.map((s) => s.spot)).toEqual([0, 1, null]);
  });

  it('weighs a pallet by its fill and the item\'s net weight', () => {
    const [s] = truckSlots(vehicle, [line('k1', 'a', '1', 'pallet')], units);
    expect(s!.weightKg).toBe(10);
  });

  it('ignores lines of other trucks and empty lines', () => {
    expect(truckSlots(vehicle, [{ ...line('k1', 'a', '1', 'pallet'), vehicle_id: 'v2' }, line('k2', 'a', '0', 'pallet')], units)).toEqual([]);
  });
});

describe('overweightSpots', () => {
  it('names the pallet that crosses the payload and every one after it', () => {
    const slots = truckSlots({ ...vehicle, length: 4.8 }, [line('k1', 'a', '3', 'pallet')], units); // 10 kg each, 25 kg payload
    expect([...overweightSpots(vehicle, slots)]).toEqual([2]);
  });
});

describe('truckSpec', () => {
  it('leaves out pallets still on their way', () => {
    const slots = truckSlots(vehicle, [line('k1', 'a', '2', 'pallet')], units);
    const spec = truckSpec(vehicle, slots, new Set(['k1:1']), (id) => units.get(id));
    expect(spec.pallets.map((p) => p.spot)).toEqual([0]);
    // The weight still counts: the truck sags under what is on the shipment, not only what has landed.
    expect(spec.loadRatio).toBeCloseTo(20 / 25);
  });
});

describe('badgeText', () => {
  it('reads dock · used/spots', () => {
    expect(badgeText('D2', 7, 10)).toBe('D2 · 7/10 משטחים');
    expect(badgeText(null, 0, 8)).toBe('ממתינה לרמפה · 0/8 משטחים');
  });
});
