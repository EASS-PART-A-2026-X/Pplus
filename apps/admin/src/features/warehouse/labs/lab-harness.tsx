/*
 * Mounts one lab hook against a real WarehouseScene in jsdom, without the page around it. The page
 * harness cannot pick racks (its camera is not framed in jsdom), but a scene of its own can: the
 * same pointer events that pick in scene.test.ts pick here, so each lab's scene behaviour runs.
 */
import { act, render } from '@testing-library/react';
import { vi } from 'vitest';
import { defaultLayout } from '../template';
import { WarehouseScene, type SceneCallbacks, type Selection } from '../scene';
import type { Item, Layout, StockMap } from '../model';
import type { LabCtx, LabOutput } from './registry';
import { createElement, useState } from 'react';
import { Providers } from '@/test/render';
import { MemoryRouter } from 'react-router';

/**
 * The fake renderer never runs a frame, so the scene graph's world matrices stay at identity and a
 * ray misses every rack. Updating them is what a frame would do before a pick.
 */
export function settle(scene: WarehouseScene) {
  const sc = scene as unknown as { scene: { updateMatrixWorld: (f: boolean) => void }; camera: { updateMatrixWorld: (f: boolean) => void } };
  sc.scene.updateMatrixWorld(true);
  sc.camera.updateMatrixWorld(true);
}

export interface Harness {
  scene: WarehouseScene;
  host: HTMLElement;
  canvas: HTMLCanvasElement;
  ctx: LabCtx;
  /** The lab's latest output, read after every render. */
  out: () => LabOutput;
  /** Changes some of the context (items, stock, selection) and re-renders the lab with it. */
  update: (p: Partial<LabCtx>) => void;
  setSelection: ReturnType<typeof vi.fn>;
  apply: ReturnType<typeof vi.fn>;
  startEdit: ReturnType<typeof vi.fn>;
  setHighlight: ReturnType<typeof vi.fn>;
  setColorMode: ReturnType<typeof vi.fn>;
  setView: ReturnType<typeof vi.fn>;
  dispose: () => void;
}

export const labItems: Item[] = [
  { id: 'i1', sku: 'BAG', name: 'שקית', unit: 'carton', onHand: 120, low: true },
  { id: 'i2', sku: 'CUP', name: 'כוס', unit: 'unit', onHand: 40, low: false, pack: 'bag', color: '#3B6FB6' },
];

export const labStock: StockMap = {
  'a-01/1/1': { itemId: 'i1', qty: 40, capacity: 40 },
  'a-01/1/2': { itemId: 'i2', qty: 10, capacity: 40 },
};

const callbacks = (): SceneCallbacks =>
  ({
    onPick: vi.fn(),
    onHover: vi.fn(),
    validate: vi.fn(() => null),
    onDragEnd: vi.fn(),
    onDragState: vi.fn(),
  }) as never;

/** jsdom lays nothing out: give the host and the canvas a size so a pointer can hit a rack. */
function sizeStage(scene: WarehouseScene, host: HTMLElement) {
  const canvas = (scene as unknown as { renderer: { domElement: HTMLCanvasElement } }).renderer.domElement;
  const rect = { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) };
  canvas.getBoundingClientRect = () => rect as DOMRect;
  Object.defineProperty(host, 'clientWidth', { configurable: true, value: 800 });
  Object.defineProperty(host, 'clientHeight', { configurable: true, value: 600 });
  return canvas;
}

/**
 * Builds the scene and mounts `use` with a context around it. `editing` and `layout` can differ per
 * test; the default is the template, viewed (not edited).
 */
export function harness(use: (ctx: LabCtx) => LabOutput, over: Partial<LabCtx> = {}): Harness {
  // The page's map sits in a .wh-stage element; the labs look it up by that class.
  const host = document.createElement('div');
  host.className = 'wh-stage';
  document.body.appendChild(host);
  const scene = new WarehouseScene(host, callbacks());
  const canvas = sizeStage(scene, host);
  const layout: Layout = over.layout ?? defaultLayout();
  scene.setData(layout, labStock, labItems, new Set(['i1', 'i2']));
  // Frame the whole floor, as the page does on first load, so the racks are on screen.
  scene.home(false);
  settle(scene);

  const setSelection = vi.fn((s: Selection) => void s);
  const apply = vi.fn(() => true);
  const startEdit = vi.fn();
  const setHighlight = vi.fn();
  const setColorMode = vi.fn();
  const setView = vi.fn();
  const ctx: LabCtx = {
    scene,
    layout,
    editStart: null,
    stock: labStock,
    items: labItems,
    itemById: new Map(labItems.map((i) => [i.id, i])),
    selection: null,
    setSelection,
    editing: false,
    startEdit,
    apply,
    highlightId: null,
    setHighlight,
    colorMode: 'real',
    setColorMode,
    view: '3d',
    setView,
    ...over,
  };

  // One component runs the hook and renders what it gives back, so a state change in the lab
  // (a menu opening) re-renders its overlay too.
  let latest: LabOutput = {};
  let patch: (p: Partial<LabCtx>) => void = () => {};
  const Lab = () => {
    const [c, setC] = useState<LabCtx>(ctx);
    patch = (p) => setC((prev) => ({ ...prev, ...p }));
    latest = use(c);
    return createElement(
      'div',
      { 'data-probe': '' },
      latest.overlay ?? null,
      latest.legend ?? null,
      latest.mapControl ?? null,
      latest.overviewCard ?? null,
    );
  };
  const mounted = render(createElement(Providers, null, createElement(MemoryRouter, null, createElement(Lab))));
  const update = (p: Partial<LabCtx>) => act(() => patch(p));

  return {
    scene,
    host,
    canvas,
    ctx,
    out: () => latest,
    update,
    setSelection,
    apply,
    startEdit,
    setHighlight,
    setColorMode,
    setView,
    dispose: () => {
      mounted.unmount();
      scene.dispose();
      host.remove();
    },
  };
}

/** Screen position (stage pixels) of a rack's centre. */
export function rackAt(h: Harness, id: string) {
  const r = h.scene.rackObject(id);
  if (!r) throw new Error(`no rack ${id}`);
  return h.scene.toScreen(r.position);
}

/** A press and release of one mouse button at a point on the stage. */
export function click(h: Harness, x: number, y: number, button = 0, ctrlKey = false) {
  const ev = (type: string, buttons: number) =>
    new PointerEvent(type, { clientX: x, clientY: y, button, buttons, ctrlKey, bubbles: true, pointerId: 1, pointerType: 'mouse' } as never);
  // Inside act, so the lab's state changes have rendered before the test reads its output.
  act(() => {
    h.canvas.dispatchEvent(ev('pointermove', 0));
    h.canvas.dispatchEvent(ev('pointerdown', button === 2 ? 2 : 1));
    h.canvas.dispatchEvent(ev('pointerup', 0));
  });
}
