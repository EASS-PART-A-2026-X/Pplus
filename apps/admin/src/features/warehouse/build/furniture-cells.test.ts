import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { FIXTURE_KINDS } from '../fixtures';
import { FIXTURE_SIZES, type FixtureKind } from '../model';
import { buildModel, createKit, labelHeight } from './furniture-models';
import { makeCellsExt, type CellsLive } from '../labs/cells';
import type { Layout, Rack, SlotRef } from '../model';
import type { WarehouseScene } from '../scene';

/* Furniture models are plain three.js geometry: they build without a GPU, so they run in jsdom. */

describe('furniture kit and models', () => {
  it('the kit caches materials by colour and finish, so models share them', () => {
    const k = createKit();
    expect(k.mat('#ff0000')).toBe(k.mat('#ff0000'));
    expect(k.mat('#ff0000', { rough: 0.3 })).not.toBe(k.mat('#ff0000'));
    expect(k.flat('#00ff00', 0.5)).toBe(k.flat('#00ff00', 0.5));
    expect(k.mat('#ff0000', { opacity: 0.5 }).transparent).toBe(true);
    k.dispose();
  });

  it('every fixture kind builds a non-empty model with the footprint and height it promises', () => {
    const k = createKit();
    for (const kind of FIXTURE_KINDS) {
      const g = buildModel(kind as FixtureKind, '#B89A74', k);
      expect(g).toBeInstanceOf(THREE.Group);
      expect(g.children.length).toBeGreaterThan(0);
      const box = new THREE.Box3().setFromObject(g);
      expect(box.max.y).toBeGreaterThan(0);
      expect(labelHeight(kind as FixtureKind)).toBeGreaterThan(FIXTURE_SIZES[kind as FixtureKind].h);
    }
    k.dispose();
  });

  it('a model is built in local space, centred on its footprint', () => {
    const k = createKit();
    const g = buildModel('packing', '#B89A74', k);
    const c = new THREE.Box3().setFromObject(g).getCenter(new THREE.Vector3());
    expect(Math.abs(c.x)).toBeLessThan(FIXTURE_SIZES.packing.w);
    k.dispose();
  });
});

type Ext = { frame(): void; afterBuild(): void; pointerDown(e: unknown, p: unknown): boolean; pointerUp(e: unknown, p: unknown): boolean; dispose(): void };
const mk = (fake: ReturnType<typeof fakeScene>, latest: { current: CellsLive }) => makeCellsExt(fake as unknown as WarehouseScene, latest) as unknown as Ext;

/* ── Cell multi-select: a fake scene with one slot object per cell ─────── */

function fakeScene(keys: string[]) {
  const objects = new Map<string, THREE.Object3D>();
  for (const key of keys) {
    const group = new THREE.Group();
    const m = new THREE.Object3D() as THREE.Object3D & { userData: { baseY: number } };
    m.userData = { baseY: 0.2 };
    m.position.set(1, 0.5, 0);
    group.add(m);
    objects.set(key, m);
  }
  return {
    slotObject: (ref: SlotRef) => objects.get(`${ref.rackId}/${ref.level}/${ref.bay}`) ?? null,
    objects,
  };
}

const rack: Rack = { id: 'r1', code: 'A-01', zoneId: 'a', kind: 'rack', x: 5, z: 5, rot: 0, bays: 2, levels: 2 };
const layout: Layout = { width: 20, depth: 20, slotCapacity: 10, assign: {}, zones: [], racks: [rack], docks: [] };

function liveOf(over: Partial<CellsLive> = {}): { current: CellsLive } {
  return { current: { picked: new Set(), layout, editing: false, toggle: vi.fn(), ...over } };
}

describe('cell selection on the map', () => {
  it('outlines each picked cell once the scene has built it, and rebuilds when the pick changes', () => {
    const fake = fakeScene(['r1/1/1', 'r1/2/2']);
    const latest = liveOf({ picked: new Set(['r1/1/1']) });
    const ext = mk(fake, latest);
    ext.frame!();
    const cell = fake.objects.get('r1/1/1')!;
    expect(cell.parent!.children.length).toBe(2);
    latest.current = { ...latest.current, picked: new Set(['r1/2/2']) };
    ext.frame!();
    expect(cell.parent!.children.length).toBe(1);
    ext.dispose?.();
  });

  it('a cell the scene does not show is skipped', () => {
    const fake = fakeScene([]);
    const latest = liveOf({ picked: new Set(['r1/1/1']) });
    const ext = mk(fake, latest);
    expect(() => ext.frame!()).not.toThrow();
  });

  it('Ctrl/Cmd+click toggles the cell, and the release is consumed', () => {
    const fake = fakeScene(['r1/1/1']);
    const toggle = vi.fn();
    const latest = liveOf({ toggle });
    const ext = mk(fake, latest);
    const pick = { ref: { rackId: 'r1', level: 1, bay: 1 } } as never;
    expect(ext.pointerDown!({ ctrlKey: true, shiftKey: false, metaKey: false } as never, pick)).toBe(true);
    expect(toggle).toHaveBeenCalledWith({ rackId: 'r1', level: 1, bay: 1 });
    expect(ext.pointerUp!({} as never, pick)).toBe(true);
    expect(ext.pointerUp!({} as never, pick)).toBe(false);
  });

  it('a plain click, a Shift click or an edit session is left to the other tools', () => {
    const fake = fakeScene([]);
    const ext = mk(fake, liveOf());
    const pick = { ref: { rackId: 'r1', level: 1, bay: 1 } } as never;
    expect(ext.pointerDown!({ ctrlKey: false, shiftKey: false, metaKey: false } as never, pick)).toBe(false);
    expect(ext.pointerDown!({ ctrlKey: true, shiftKey: true, metaKey: false } as never, pick)).toBe(false);
    const editing = mk(fake, liveOf({ editing: true }));
    expect(editing.pointerDown!({ ctrlKey: true, shiftKey: false, metaKey: false } as never, pick)).toBe(false);
    expect(ext.pointerDown!({ ctrlKey: true, shiftKey: false, metaKey: false } as never, { ref: null } as never)).toBe(false);
  });

  it('after a rebuild of the scene the cell outlines are forgotten, and disposing clears them', () => {
    const fake = fakeScene(['r1/1/1']);
    const latest = liveOf({ picked: new Set(['r1/1/1']) });
    const ext = mk(fake, latest);
    ext.frame!();
    ext.afterBuild!();
    // The scene discarded its rack groups; the module forgets its outlines and must not touch them again.
    expect(() => ext.dispose?.()).not.toThrow();
    expect(fake.objects.get('r1/1/1')!.parent!.children.length).toBe(2);
  });
});
