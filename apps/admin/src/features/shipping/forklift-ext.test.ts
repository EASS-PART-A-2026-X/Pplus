import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('three', async (orig) => (await import('@/test/three-webgl')).threeWithFakeRenderer(await orig<typeof import('three')>()));
import { WarehouseScene, type SceneCallbacks } from '../warehouse/scene';
import { defaultLayout } from '../warehouse/template';
import type { Trip } from './forklift-plan';
import { createForkliftExt, poseAt, type ForkliftExt } from './forklift-ext';
import { createLoadingExt } from './loading-ext';

const callbacks = (): SceneCallbacks =>
  ({ onPick: vi.fn(), onHover: vi.fn(), validate: vi.fn(() => null), onDragEnd: vi.fn(), onDragState: vi.fn() }) as never;

const layout = defaultLayout();
const rack = layout.racks[0]!;

const trip = (n: number, over: Partial<Trip> = {}): Trip => ({
  id: `t${n}`,
  kind: 'load',
  itemId: 'i1',
  lineKey: `line${n}`,
  vehicleId: 'v1',
  spot: n,
  from: { rackId: rack.id, level: 1, bay: 1 },
  to: { dockId: 'd1' },
  ...over,
});

let host: HTMLElement;
let scene: WarehouseScene;
let detach: () => void;
let clock = 0;
let enabled = true;
let landed: Trip[];
let queue: number[];
let ext: ForkliftExt;

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  host = document.createElement('div');
  document.body.appendChild(host);
  Object.defineProperty(host, 'clientWidth', { configurable: true, value: 800 });
  Object.defineProperty(host, 'clientHeight', { configurable: true, value: 600 });
  scene = new WarehouseScene(host, callbacks());
  scene.setData(layout, {}, [], new Set());
  const loading = createLoadingExt(scene, { onTruckTap: vi.fn(), onEmptyDockTap: vi.fn(), onPalletTap: vi.fn(), onHoverPallet: vi.fn() });
  clock = 1000;
  enabled = true;
  landed = [];
  queue = [];
  ext = createForkliftExt(scene, loading, { enabled: () => enabled, onLanded: (t) => landed.push(t), onQueue: (n) => queue.push(n), now: () => clock });
  detach = scene.use(ext);
});

afterEach(() => {
  detach();
  scene.dispose();
  host.remove();
  vi.restoreAllMocks();
});

const forklifts = () => scene.three.scene.getObjectByName('forklifts')!;
const visible = () => forklifts().children.filter((c) => c.visible).length;

describe('forklift loading', () => {
  it('disabled setting lands pallets instantly', () => {
    enabled = false;
    ext.load(trip(1));
    expect(landed.map((t) => t.id)).toEqual(['t1']);
    expect(ext.busy).toBe(false);
    expect(queue).toEqual([]);
  });

  it('lands a pallet when the forklift sets it down, not before', () => {
    ext.load(trip(1));
    expect(landed).toEqual([]);
    expect(queue.at(-1)).toBe(1);
    ext.frame!(clock + 100);
    expect(visible()).toBe(1);
    ext.frame!(clock + 10_000);
    expect(landed.map((t) => t.id)).toEqual(['t1']);
    expect(visible()).toBe(0);
    expect(queue.at(-1)).toBe(0);
  });

  it('finishAll snaps pallets', () => {
    for (let i = 1; i <= 5; i++) ext.load(trip(i));
    ext.frame!(clock + 50);
    expect(landed).toEqual([]);
    ext.finishAll();
    expect(landed.map((t) => t.id).sort()).toEqual(['t1', 't2', 't3', 't4', 't5']);
    expect(visible()).toBe(0);
    expect(ext.busy).toBe(false);
    expect(queue.at(-1)).toBe(0);
  });

  it('onQueue reports queued count', () => {
    for (let i = 1; i <= 5; i++) ext.load(trip(i));
    // Three forklifts moving and two waiting: five on the way.
    expect(queue.at(-1)).toBe(5);
    ext.frame!(clock + 50);
    expect(visible()).toBe(3);
    ext.frame!(clock + 100_000);
    expect(queue.at(-1)).toBe(0);
    expect(landed).toHaveLength(5);
  });

  it('scene is not dirtied when idle', () => {
    const before = forklifts().children.length;
    ext.frame!(clock + 16);
    expect(ext.busy).toBe(false);
    expect(forklifts().children).toHaveLength(before);
    expect(visible()).toBe(0);
    expect(queue).toEqual([]);
  });

  it('turning the setting off mid-trip lands everything', () => {
    ext.load(trip(1));
    ext.frame!(clock + 50);
    enabled = false;
    ext.frame!(clock + 100);
    expect(landed).toHaveLength(1);
    expect(visible()).toBe(0);
  });

  it('cancelling before pick-up lands nothing', () => {
    ext.load(trip(1));
    ext.frame!(clock + 50);
    ext.cancel('line1', 1);
    ext.frame!(clock + 100_000);
    expect(landed).toEqual([]);
    expect(ext.busy).toBe(false);
  });

  it('cancelling after pick-up carries the pallet back and lands nothing', () => {
    ext.load(trip(1));
    ext.frame!(clock + 1500);
    ext.cancel('line1', 1);
    ext.frame!(clock + 100_000);
    expect(landed).toEqual([]);
    expect(ext.busy).toBe(false);
  });

  it('cancelling a pallet already in the truck sends a forklift to fetch it out', () => {
    ext.load(trip(1));
    clock += 20_000;
    ext.frame!(clock);
    expect(landed).toHaveLength(1);
    ext.cancel('line1', 1);
    expect(ext.busy).toBe(true);
    expect(queue.at(-1)).toBe(1);
    clock += 20_000;
    ext.frame!(clock);
    expect(landed).toHaveLength(1); // a return trip lands nothing
    expect(ext.busy).toBe(false);
  });

  it('cancelling an unknown line does nothing', () => {
    ext.cancel('nope', null);
    expect(ext.busy).toBe(false);
  });

  it('dispose removes the forklifts from the scene', () => {
    ext.load(trip(1));
    ext.frame!(clock + 50);
    detach();
    expect(scene.three.scene.getObjectByName('forklifts')).toBeUndefined();
    detach = () => {};
  });
});

describe('poseAt', () => {
  it('never positions from the zero-length placeholder leg', () => {
    const legs = [{ phase: 'wait' as const, path: [[0, 0]] as [number, number][], t0: 5, t1: 5, forkY0: 0, forkY1: 0 }];
    expect(poseAt(legs, 5)).toBeNull();
  });

  it('keeps to the leg, faces its direction, and backs out of docks', () => {
    const legs = [
      { phase: 'drive' as const, path: [[0, 0], [10, 0]] as [number, number][], t0: 0, t1: 10, forkY0: 0, forkY1: 0 },
      { phase: 'exit' as const, path: [[10, 0], [10, 10]] as [number, number][], t0: 10, t1: 20, forkY0: 0, forkY1: 0, dockId: 'd1' },
    ];
    const a = poseAt(legs, 5)!;
    expect([a.x, a.z, a.nx, a.nz]).toEqual([5, 0, 1, 0]);
    const b = poseAt(legs, 15)!;
    expect([b.x, b.z]).toEqual([10, 5]);
    expect([b.nx + 0, b.nz, b.tx + 0, b.tz]).toEqual([0, -1, 0, 1]);
  });
});
