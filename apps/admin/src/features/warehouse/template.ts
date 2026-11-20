import { DEFAULT_CAPACITY, type Layout, type Rack } from './model';

/*
 * Starting floor plan: 48 × 30 m, four zones, nine racks and three floor-stacking blocks. It is
 * a starting point to be dragged into the shape of the real warehouse, not a claim about it.
 * Zone colours are the brand green and amber plus two muted hues for the "by zone" view.
 */

const rack = (id: string, zoneId: string, x: number, z: number, bays: number, levels: number, kind: Rack['kind'] = 'rack'): Rack => ({
  id,
  code: id.toUpperCase(),
  zoneId,
  kind,
  x,
  z,
  rot: 0,
  bays,
  levels,
});

export function defaultLayout(): Layout {
  return {
    width: 48,
    depth: 30,
    slotCapacity: DEFAULT_CAPACITY,
    assign: {},
    zones: [
      { id: 'a', name: 'שקיות ושקים', color: '#0F6E56', x: 1.5, z: 1.5, w: 23, d: 16 },
      { id: 'b', name: 'גלילים וניילון', color: '#3B6FB6', x: 26.5, z: 1.5, w: 20, d: 16 },
      { id: 'c', name: 'אחסון רצפה', color: '#7A5BB5', x: 26.5, z: 20, w: 20, d: 8 },
      { id: 'd', name: 'קבלה ומשלוח', color: '#B9770E', x: 1.5, z: 20, w: 23, d: 8 },
    ],
    // Aisles of ~4 m between rack rows and between rack ends: room to walk, and to see, between them.
    racks: [
      rack('a-01', 'a', 7, 4, 6, 4),
      rack('a-02', 'a', 19, 4, 6, 4),
      rack('a-03', 'a', 7, 9, 6, 4),
      rack('a-04', 'a', 19, 9, 6, 4),
      rack('a-05', 'a', 7, 14, 6, 3),
      rack('a-06', 'a', 19, 14, 6, 3),
      rack('b-01', 'b', 36.5, 4, 8, 5),
      rack('b-02', 'b', 36.5, 9, 8, 5),
      rack('b-03', 'b', 36.5, 14, 8, 4),
      rack('c-01', 'c', 31.5, 24, 5, 2, 'floor'),
      rack('c-02', 'c', 41.5, 24, 4, 2, 'floor'),
      rack('d-01', 'd', 18.5, 24, 3, 1, 'floor'),
    ],
    docks: [
      { id: 'd1', label: 'רמפה 1', x: 5 },
      { id: 'd2', label: 'רמפה 2', x: 10.5 },
      { id: 'd3', label: 'רמפה 3', x: 16 },
    ],
  };
}
