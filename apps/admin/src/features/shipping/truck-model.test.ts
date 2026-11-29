import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BX0, TruckModel, disposeTruckKit, spotPlace, truckKit, type TruckKit, type TruckSpec } from './truck-model';

const pallet = (itemId: string, spot: number | null, color: string | null = '#3B6FB6') => ({ itemId, color, label: '75×90', fill: 0.5, spot });
const spec = (over: Partial<TruckSpec> = {}): TruckSpec => ({
  id: 't1',
  name: 'משאית',
  plate: '12-345-67',
  kind: 'medium',
  length: 6,
  width: 2.4,
  height: 2.5,
  loadRatio: 0.4,
  pallets: [pallet('i1', 0), pallet('i1', 1), pallet('i2', null, null)],
  ...over,
});

let kit: TruckKit;
let model: TruckModel;
// Far enough in the future that every pallet has "driven in" and been placed.
const later = () => performance.now() + 5000;

beforeEach(() => {
  // jsdom has no 2D canvas; the textures are drawn onto nothing (and say so on stderr unless silenced).
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  kit = truckKit('light');
  model = new TruckModel(spec(), kit);
});

afterEach(() => {
  model.dispose();
  disposeTruckKit(kit);
  vi.restoreAllMocks();
});

describe('spotPlace', () => {
  it('puts the first spot against the headboard and every spot inside the truck floor', () => {
    const t = spec();
    const first = spotPlace(t, 0);
    expect(first.x - first.px / 2).toBeGreaterThanOrEqual(BX0);
    for (let s = 0; s < 8; s++) {
      const p = spotPlace(t, s);
      expect(p.z - p.pz / 2).toBeGreaterThanOrEqual(-t.width / 2 - 1e-9);
      expect(p.z + p.pz / 2).toBeLessThanOrEqual(t.width / 2 + 1e-9);
    }
  });

  it('gives every spot its own place, none overlapping another', () => {
    const t = spec();
    const places = Array.from({ length: 8 }, (_, s) => spotPlace(t, s));
    for (let a = 0; a < places.length; a++)
      for (let b = a + 1; b < places.length; b++) {
        const A = places[a]!;
        const B = places[b]!;
        const apartX = Math.abs(A.x - B.x) >= (A.px + B.px) / 2 - 1e-9;
        const apartZ = Math.abs(A.z - B.z) >= (A.pz + B.pz) / 2 - 1e-9;
        expect(apartX || apartZ).toBe(true);
      }
  });
});

describe('TruckModel: the truck and its cargo', () => {
  it('builds a cab and a cargo box whose rear end follows the box length', () => {
    expect(model.bx1).toBeCloseTo(BX0 + 6);
    expect(model.root.children.length).toBeGreaterThan(3);
  });

  it('brings in only the pallets that have a spot, and they become pickable once placed', () => {
    expect(model.pickables()).toHaveLength(0);
    model.tick(later());
    const picks = model.pickables();
    expect(picks).toHaveLength(2);
    expect(picks.every((p) => p.userData.itemId === 'i1')).toBe(true);
  });

  it('settles the pallets on their spots and then reports that nothing moves any more', () => {
    for (let i = 0; i < 400; i++) model.tick(later() + i * 16);
    expect(model.tick(later() + 10_000)).toBe(false);
    const spot = model.spotWorld(0);
    const first = model.pickables()[0]!;
    const world = first.getWorldPosition(new THREE.Vector3());
    expect(world.x).toBeCloseTo(spot.x, 2);
    expect(world.z).toBeCloseTo(spot.z, 2);
  });

  it('gives the world position of a spot, which follows how the truck is turned and parked', () => {
    model.root.updateMatrixWorld(true);
    const before = model.spotWorld(0);
    model.root.rotation.y = Math.PI / 2;
    model.root.position.set(10, 0, 20);
    const after = model.spotWorld(0);
    const p = spotPlace(spec(), 0);
    // Truck x runs along world -z once turned a quarter; the floor sits at the same height.
    expect(after.x).toBeCloseTo(10 + p.z, 5);
    expect(after.z).toBeCloseTo(20 - p.x, 5);
    expect(after.y).toBeCloseTo(before.y, 5);
  });

  it('updates in place when only the pallets change, and rebuilds when the truck itself changes', () => {
    model.tick(later());
    const root = model.root;
    model.update(spec({ pallets: [pallet('i1', 0)] }));
    model.tick(later());
    expect(model.pickables()).toHaveLength(1);
    expect(model.root).toBe(root);
    model.update(spec({ length: 7.5, pallets: [pallet('i1', 0)] }));
    expect(model.bx1).toBeCloseTo(BX0 + 7.5);
    expect(model.root).toBe(root);
  });

  it('lights the pallets of the chosen product only', () => {
    model.tick(later());
    model.setHighlight('i1');
    const glow = () => model.pickables().map((p) => (p.userData.mats as THREE.MeshStandardMaterial[])[0]!.emissiveIntensity);
    expect(glow().every((g) => g > 0)).toBe(true);
    model.setHighlight(null);
    expect(glow().every((g) => g === 0)).toBe(true);
  });

  it('finds the top of one product\'s pallets, or nothing for an unknown product', () => {
    model.tick(later());
    expect(model.itemTop('i1')).not.toBeNull();
    expect(model.itemTop('nope')).toBeNull();
  });

  it('hides the roof on request', () => {
    const roof = model.root.getObjectByName('roof') as THREE.Mesh;
    expect(roof.visible).toBe(true);
    model.setRoofVisible(false);
    expect(roof.visible).toBe(false);
    model.setRoofVisible(true);
    expect(roof.visible).toBe(true);
  });
});

describe('TruckModel: the ghost spot and the reserved spots', () => {
  const ghostOf = () => model.root.getObjectByName('ghost') as THREE.Group;

  it('shows a green ghost on a spot, red when over the limit, and hides it again', () => {
    model.setGhost(2, 'ok');
    const g = ghostOf();
    expect(g.visible).toBe(true);
    const fill = (g.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material;
    const green = fill.color.getHex();
    model.setGhost(2, 'over');
    expect(fill.color.getHex()).not.toBe(green);
    expect(fill.color.r).toBeGreaterThan(fill.color.g);
    model.setGhost(null, 'ok');
    expect(g.visible).toBe(false);
  });

  it('keeps animating while the ghost shows, and stops when it is hidden', () => {
    model.tick(later());
    model.setGhost(1, 'ok');
    expect(model.tick(later() + 100)).toBe(true);
    model.setGhost(null, 'ok');
    for (let i = 0; i < 400; i++) model.tick(later() + 1000 + i * 16);
    expect(model.tick(later() + 20_000)).toBe(false);
  });

  it('draws an outline per reserved spot, and the over ones pulse red', () => {
    const r = model.root.getObjectByName('reserved') as THREE.Group;
    model.setReserved([0, 1, 2], [2]);
    expect(r.children).toHaveLength(3);
    const lines = r.children as THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>[];
    const over = lines.filter((l) => l.material.color.r > l.material.color.g);
    expect(over).toHaveLength(1);
    const a = over[0]!.material.opacity;
    model.tick(later());
    model.tick(later() + 137);
    expect(over[0]!.material.opacity).not.toBe(a);
    model.setReserved([], []);
    expect(r.children).toHaveLength(0);
  });

  it('keeps the animation going only while an over spot is shown', () => {
    for (let i = 0; i < 400; i++) model.tick(later() + i * 16);
    model.setReserved([0], []);
    expect(model.tick(later() + 10_000)).toBe(false);
    model.setReserved([0], [0]);
    expect(model.tick(later() + 10_100)).toBe(true);
  });

  it('keeps the ghost and the reserved outlines when the truck is rebuilt', () => {
    model.setGhost(1, 'ok');
    model.setReserved([0, 1], []);
    model.update(spec({ length: 7 }));
    expect(ghostOf().visible).toBe(true);
    expect((model.root.getObjectByName('reserved') as THREE.Group).children).toHaveLength(2);
  });
});

describe('TruckModel: curtains and driving off', () => {
  it('opens and closes the curtain side', () => {
    model.setCurtains(0);
    const curtain = model.root.getObjectByName('curtain') as THREE.Mesh;
    const bunch = model.root.getObjectByName('bunch') as THREE.Group;
    expect(curtain.visible).toBe(true);
    expect(curtain.scale.x).toBeCloseTo(1);
    expect(bunch.visible).toBe(false);
    model.setCurtains(1);
    expect(curtain.visible).toBe(false);
    expect(bunch.visible).toBe(true);
    model.setCurtains(0.5);
    expect(curtain.scale.x).toBeCloseTo(0.5);
  });

  it('draws the curtain, drives away, hides the truck and only then reports', () => {
    const done = vi.fn();
    model.driveOff(done);
    expect(model.driving).toBe(true);
    let now = performance.now();
    model.tick(now + 100);
    expect(done).not.toHaveBeenCalled();
    for (let i = 0; i < 400 && model.driving; i++) model.tick((now += 50) + 10_000);
    // Real time has to pass: step the clock until the truck is gone.
    for (let t = 0; t < 8000 && model.driving; t += 50) model.tick(performance.now() + t + 100);
    expect(model.driving).toBe(false);
    expect(model.root.visible).toBe(false);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('reports at once when the user prefers reduced motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const done = vi.fn();
    model.driveOff(done);
    expect(done).toHaveBeenCalledTimes(1);
    expect(model.driving).toBe(false);
    vi.unstubAllGlobals();
  });

  it('still reports done when the truck is rebuilt or removed while driving off', () => {
    const rebuilt = vi.fn();
    model.driveOff(rebuilt);
    model.update(spec({ length: 7 }));
    expect(rebuilt).toHaveBeenCalledTimes(1);
    expect(model.driving).toBe(false);
    const removed = vi.fn();
    model.driveOff(removed);
    model.dispose();
    expect(removed).toHaveBeenCalledTimes(1);
  });

  it('drives from where it waits to a ramp that has freed up, and ends parallel to it', () => {
    model.root.position.set(20, 0, 30);
    model.home.set(5, 0, 12);
    model.driveHome();
    expect(model.driving).toBe(true);
    for (let t = 0; t < 8000 && model.driving; t += 50) model.tick(performance.now() + t + 100);
    expect(model.driving).toBe(false);
    expect(model.root.position.x).toBeCloseTo(5);
    expect(model.root.position.z).toBeCloseTo(12);
    expect(model.root.rotation.y).toBeCloseTo(Math.PI / 2);
  });

  it('arrives from the road, then opens the curtain', () => {
    model.home.set(5, 0, 12);
    model.arrive();
    expect(model.root.position.z).toBeCloseTo(52);
    expect(model.driving).toBe(true);
    const t0 = performance.now();
    for (let t = 0; t < 9000 && model.driving; t += 50) model.tick(t0 + t + 100);
    expect(model.driving).toBe(false);
    expect(model.root.position.z).toBeCloseTo(12, 3);
    expect((model.root.getObjectByName('curtain') as THREE.Mesh).visible).toBe(false);
  });
});

describe('TruckModel: muted trucks (other shipments)', () => {
  const meshes = () => {
    const out: THREE.Mesh[] = [];
    model.root.traverse((o) => {
      if (o instanceof THREE.Mesh && !o.userData.noMute) out.push(o);
    });
    return out;
  };
  const mats = (m: THREE.Mesh) => (Array.isArray(m.material) ? m.material : [m.material]);

  it('makes every surface partly see-through and restores the originals', () => {
    model.tick(later());
    const before = meshes().map((m) => m.material);
    model.setMuted(true);
    for (const m of meshes()) for (const x of mats(m)) expect(x.transparent).toBe(true);
    for (const m of meshes()) for (const x of mats(m)) expect(x.opacity).toBeLessThan(1);
    model.setMuted(false);
    expect(meshes().map((m) => m.material)).toEqual(before);
  });

  it('does not touch the materials the other trucks share', () => {
    model.setMuted(true);
    expect(kit.M.paint.transparent).toBe(false);
    expect(kit.M.paint.opacity).toBe(1);
  });

  it('mutes pallets that arrive later and survives a rebuild', () => {
    model.setMuted(true);
    model.update(spec({ pallets: [pallet('i1', 0), pallet('i3', 1)] }));
    model.tick(later());
    for (const p of model.pickables()) p.traverse((o) => o instanceof THREE.Mesh && expect(mats(o).every((x) => x.transparent)).toBe(true));
    model.update(spec({ length: 7, pallets: [pallet('i1', 0)] }));
    for (const m of meshes()) for (const x of mats(m)) expect(x.transparent).toBe(true);
  });

  it('is a no-op when asked for the state it is already in', () => {
    const original = meshes().map((m) => m.material);
    model.setMuted(false);
    expect(meshes().map((m) => m.material)).toEqual(original);
    model.setMuted(true);
    const muted = meshes().map((m) => m.material);
    expect(muted).not.toEqual(original);
    model.setMuted(true);
    expect(meshes().map((m) => m.material)).toEqual(muted);
    model.setMuted(false);
    expect(meshes().map((m) => m.material)).toEqual(original);
  });
});

describe('TruckModel: tidying up', () => {
  it('detaches from its parent and frees what it owns', () => {
    const parent = new THREE.Group();
    parent.add(model.root);
    model.tick(later());
    const geo = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose');
    model.dispose();
    expect(model.root.parent).toBeNull();
    expect(geo).toHaveBeenCalled();
    // Disposing twice (the afterEach does) is harmless.
  });

  it('does not free the shared kit when one truck goes', () => {
    const tire = vi.spyOn(kit.tires.tire, 'dispose');
    const paint = vi.spyOn(kit.M.paint, 'dispose');
    model.dispose();
    expect(tire).not.toHaveBeenCalled();
    expect(paint).not.toHaveBeenCalled();
  });

  it('frees the kit once', () => {
    const k = truckKit('dark');
    const spy = vi.spyOn(k.M.paint, 'dispose');
    disposeTruckKit(k);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
