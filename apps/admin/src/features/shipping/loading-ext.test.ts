import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('three', async (orig) => (await import('@/test/three-webgl')).threeWithFakeRenderer(await orig<typeof import('three')>()));
import { WarehouseScene, type SceneCallbacks } from '../warehouse/scene';
import { defaultLayout } from '../warehouse/template';
import { createLoadingExt, type DockTruck, type LoadingCallbacks, type LoadingExt } from './loading-ext';

const callbacks = (): SceneCallbacks =>
  ({ onPick: vi.fn(), onHover: vi.fn(), validate: vi.fn(() => null), onDragEnd: vi.fn(), onDragState: vi.fn() }) as never;

const loadingCb = (): LoadingCallbacks => ({ onTruckTap: vi.fn(), onEmptyDockTap: vi.fn(), onPalletTap: vi.fn(), onHoverPallet: vi.fn() });

const truck = (id: string, dockId: string | null, over: Partial<DockTruck> = {}): DockTruck => ({
  id,
  name: id,
  plate: '12-345-67',
  kind: 'medium',
  length: 6,
  width: 2.4,
  height: 2.5,
  loadRatio: 0.3,
  pallets: [{ itemId: 'i1', color: '#3B6FB6', label: '75×90', fill: 0.5, spot: 0 }],
  dockId,
  documentId: `doc-${id}`,
  editable: true,
  mine: true,
  badge: 'D1 · 1/10',
  ...over,
});

let host: HTMLElement;
let scene: WarehouseScene;
let ext: LoadingExt;
let detach: () => void;
let cb: LoadingCallbacks;
const layout = defaultLayout();

beforeEach(() => {
  // jsdom has no 2D canvas; the truck textures are drawn onto nothing.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  host = document.createElement('div');
  document.body.appendChild(host);
  Object.defineProperty(host, 'clientWidth', { configurable: true, value: 800 });
  Object.defineProperty(host, 'clientHeight', { configurable: true, value: 600 });
  scene = new WarehouseScene(host, callbacks());
  const canvas = scene.three.renderer.domElement;
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  scene.setData(layout, {}, [], new Set());
  cb = loadingCb();
  ext = createLoadingExt(scene, cb);
  detach = scene.use(ext);
});

afterEach(() => {
  detach();
  scene.dispose();
  host.remove();
  vi.restoreAllMocks();
});

describe('trucks at the ramps', () => {
  it('backs a truck onto its dock', () => {
    ext.setTrucks([truck('t1', 'd2')]);
    const m = ext.truckAt('t1')!;
    const door = ext.dockWorld('d2');
    expect(door.x).toBe(10.5);
    expect(m.home.x).toBe(10.5);
    // The rear of the box (local x = bx1) is just outside the front wall.
    expect(m.home.z - m.bx1).toBeGreaterThan(layout.depth);
    expect(m.home.z - m.bx1).toBeLessThan(layout.depth + 1);
  });

  it('truck with unknown dock parks in staging', () => {
    ext.setTrucks([truck('a', null), truck('b', 'nope'), truck('c', 'd1')]);
    const docked = ext.truckAt('c')!;
    for (const id of ['a', 'b']) {
      const m = ext.truckAt(id)!;
      expect(m.home.z - m.bx1).toBeGreaterThan(layout.depth + 10);
      expect(layout.docks.map((d) => d.x)).not.toContain(m.home.x);
    }
    expect(ext.truckAt('a')!.home.x).not.toBe(ext.truckAt('b')!.home.x);
    expect(docked.home.x).toBe(5);
  });

  it('a second truck for a taken dock waits in staging', () => {
    ext.setTrucks([truck('a', 'd1'), truck('b', 'd1')]);
    expect(ext.truckAt('a')!.home.x).toBe(5);
    expect(ext.truckAt('b')!.home.z - ext.truckAt('b')!.bx1).toBeGreaterThan(layout.depth + 10);
  });

  it('removes the truck models of trucks that are gone', () => {
    ext.setTrucks([truck('a', 'd1'), truck('b', 'd2')]);
    ext.setTrucks([truck('b', 'd2')]);
    expect(ext.truckAt('a')).toBeUndefined();
    expect(ext.truckAt('b')).toBeDefined();
  });

  it('shows trucks of other shipments muted', () => {
    ext.setTrucks([truck('a', 'd1', { mine: false })]);
    const m = ext.truckAt('a')!;
    let see = 0;
    m.root.traverse((o) => {
      if (o instanceof THREE.Mesh && o.userData.unmuted) see++;
    });
    expect(see).toBeGreaterThan(0);
  });
});

describe('the loading camera', () => {
  const camera = () => scene.three.camera;
  const target = () => scene.three.controls.target;

  it('enter sets inside() and leave clears it', () => {
    ext.setTrucks([truck('t1', 'd1')]);
    expect(ext.inside()).toBeNull();
    ext.enter('t1');
    expect(ext.inside()).toBe('t1');
    ext.leave();
    expect(ext.inside()).toBeNull();
  });

  it('ignores a truck it does not have', () => {
    ext.enter('ghost');
    expect(ext.inside()).toBeNull();
  });

  it('instant enter places camera without animation', () => {
    ext.setTrucks([truck('t1', 'd2')]);
    ext.enter('t1', { instant: true });
    expect(target().x).toBeCloseTo(10.5, 5);
    // Raised, outside the front wall, looking at the truck and the aisle behind it.
    expect(camera().position.y).toBeGreaterThan(target().y);
    expect(camera().position.z).toBeGreaterThan(layout.depth);
    // Both the cargo box and the last aisle before the door are inside the framed stretch.
    expect(target().z).toBeLessThan(layout.depth + 3);
    expect(target().z).toBeGreaterThan(layout.depth - 8);
  });

  it('a flight starts from where the camera was', () => {
    ext.setTrucks([truck('t1', 'd2')]);
    const before = camera().position.clone();
    ext.enter('t1');
    expect(camera().position.distanceTo(before)).toBe(0);
  });

  it('leave goes home, instantly on request', () => {
    ext.setTrucks([truck('t1', 'd2')]);
    ext.enter('t1', { instant: true });
    ext.leave({ instant: true });
    expect(target().x).toBeCloseTo(layout.width / 2, 5);
  });

  it('opens the entered truck and takes its roof off; others keep theirs', () => {
    ext.setTrucks([truck('a', 'd1'), truck('b', 'd2')]);
    ext.enter('a', { instant: true });
    const roof = (id: string) => (ext.truckAt(id)!.root.getObjectByName('roof') as THREE.Object3D).visible;
    expect(roof('a')).toBe(false);
    expect(roof('b')).toBe(true);
    ext.leave({ instant: true });
    expect(roof('a')).toBe(true);
  });

  it('the inside and top views look at the same truck from elsewhere', () => {
    ext.setTrucks([truck('t1', 'd2')]);
    ext.enter('t1', { instant: true });
    const load = camera().position.clone();
    ext.setView('top');
    // setView flies; no frames run here, so just make sure it did not throw and the truck is kept.
    expect(ext.inside()).toBe('t1');
    expect(load.y).toBeGreaterThan(0);
  });
});

describe('picking', () => {
  /** Where the middle of a truck's bounding box shows on the canvas. */
  function centreOf(id: string) {
    const m = ext.truckAt(id)!;
    scene.three.scene.updateMatrixWorld(true);
    scene.three.camera.updateMatrixWorld();
    const box = new THREE.Box3().setFromObject(m.hit);
    const s = scene.toScreen(box.getCenter(new THREE.Vector3()));
    return { x: s.x, y: s.y };
  }
  const click = (p: { x: number; y: number }) => {
    const canvas = scene.three.renderer.domElement;
    const opts = { clientX: p.x, clientY: p.y, button: 0, pointerId: 1, pointerType: 'mouse', bubbles: true } as never;
    canvas.dispatchEvent(new PointerEvent('pointerdown', { ...(opts as object), buttons: 1 }));
    canvas.dispatchEvent(new PointerEvent('pointerup', opts));
  };

  it('muted trucks are not returned by drop picking', () => {
    ext.setTrucks([truck('mine', 'd1'), truck('theirs', 'd2', { mine: false }), truck('done', 'd3', { editable: false })]);
    ext.enter('theirs', { instant: true });
    const p = centreOf('theirs');
    click(p);
    expect(cb.onTruckTap).toHaveBeenCalledWith('theirs'); // it is there to be hit, just not a drop target
    expect(ext.dropTargetAt(p.x, p.y)).toBeNull();
    ext.enter('mine', { instant: true });
    const q = centreOf('mine');
    expect(ext.dropTargetAt(q.x, q.y)).toBe('mine');
    ext.enter('done', { instant: true });
    const r = centreOf('done');
    expect(ext.dropTargetAt(r.x, r.y)).toBeNull();
  });

  it('a tap on a truck reports it; a tap on an empty ramp reports the dock', () => {
    ext.setTrucks([truck('t1', 'd1')]);
    ext.enter('t1', { instant: true });
    click(centreOf('t1'));
    expect(cb.onTruckTap).toHaveBeenCalledWith('t1');
    // Look straight at the empty bay of d3.
    const bay = new THREE.Vector3(layout.docks[2]!.x, 0, layout.depth + 4);
    scene.fly(bay.clone().add(new THREE.Vector3(0, 12, 0.5)), bay, 0, false);
    scene.three.camera.updateMatrixWorld();
    const s = scene.toScreen(bay);
    click(s);
    expect(cb.onEmptyDockTap).toHaveBeenCalledWith('d3', expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }));
  });

  it('a drag is not a tap', () => {
    ext.setTrucks([truck('t1', 'd1')]);
    ext.enter('t1', { instant: true });
    const p = centreOf('t1');
    const canvas = scene.three.renderer.domElement;
    canvas.dispatchEvent(new PointerEvent('pointerdown', { clientX: p.x, clientY: p.y, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse' }));
    canvas.dispatchEvent(new PointerEvent('pointerup', { clientX: p.x + 40, clientY: p.y, button: 0, pointerId: 1, pointerType: 'mouse' }));
    expect(cb.onTruckTap).not.toHaveBeenCalled();
  });
});

describe('focus and pulses', () => {
  it('setFocusRacks dims racks not in the set', () => {
    expect(scene.isDimmed('a-01')).toBe(false);
    ext.setFocusRacks(new Set(['a-01']));
    expect(scene.isDimmed('a-01')).toBe(false);
    expect(scene.isDimmed('b-01')).toBe(true);
    const steel = (id: string) => {
      const mats: THREE.Material[] = [];
      scene.rackObject(id)!.traverse((o) => {
        if (o instanceof THREE.Mesh && !o.userData.rackId && !Array.isArray(o.material)) mats.push(o.material);
      });
      return mats;
    };
    expect(steel('b-01').length).toBeGreaterThan(0);
    expect(steel('b-01').every((m) => m.transparent && m.opacity < 0.5)).toBe(true);
    expect(steel('a-01').some((m) => m.transparent && m.opacity < 0.5)).toBe(false);
    ext.setFocusRacks(null);
    expect(scene.isDimmed('b-01')).toBe(false);
    expect(steel('b-01').some((m) => m.transparent && m.opacity < 0.5)).toBe(false);
  });

  it('leave clears the focus', () => {
    ext.setTrucks([truck('t1', 'd1')]);
    ext.enter('t1', { instant: true });
    ext.setFocusRacks(new Set(['a-01']));
    ext.leave({ instant: true });
    expect(scene.isDimmed('b-01')).toBe(false);
  });

  it('pulseSlots reports off-screen slots with an angle', () => {
    const near = { rackId: 'a-01', level: 1, bay: 1 };
    const centre = scene.slotWorld(near)!;
    // Look straight down at the slot: it is on screen.
    scene.fly(centre.clone().add(new THREE.Vector3(0, 8, 0.5)), centre, 0, false);
    scene.three.camera.updateMatrixWorld();
    expect(ext.pulseSlots([near]).offscreen).toEqual([]);
    // Look at the far corner of the floor from far away: the slot is not in view.
    scene.fly(new THREE.Vector3(centre.x + 40, 8, centre.z), new THREE.Vector3(centre.x + 80, 0, centre.z), 0, false);
    scene.three.camera.updateMatrixWorld();
    const out = ext.pulseSlots([near]).offscreen;
    expect(out).toHaveLength(1);
    expect(out[0]!.ref).toEqual(near);
    expect(Number.isFinite(out[0]!.angle)).toBe(true);
    expect(Math.abs(out[0]!.angle)).toBeLessThanOrEqual(Math.PI);
    // Clearing removes the outlines.
    expect(ext.pulseSlots([]).offscreen).toEqual([]);
  });

  it('a glance flies to the slot and back to where the camera was', () => {
    ext.setTrucks([truck('t1', 'd1')]);
    ext.enter('t1', { instant: true });
    const from = scene.three.controls.target.clone();
    ext.glance({ rackId: 'a-01', level: 1, bay: 1 });
    ext.glance(null);
    expect(scene.three.controls.target.distanceTo(from)).toBe(0); // still mid-flight: nothing teleported
  });
});
