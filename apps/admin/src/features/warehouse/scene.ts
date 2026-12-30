import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { getTheme, onThemeChange, type Theme } from '@/lib/theme';
import type { Pack } from './looks';
import { isSoftwareRenderer, mapPixelRatio } from './render-quality';
import {
  BAY_W,
  LEVEL_H,
  RACK_D,
  footprint,
  slotCode,
  slotKey,
  slotsOf,
  snap,
  type Item,
  type Layout,
  type Rack,
  type SlotRef,
  type SlotStock,
  type StockMap,
} from './model';

/*
 * The 3D warehouse. Imperative three.js kept out of React: the page owns state and pushes it in
 * through setters; the scene reports picks, hovers and finished drags through callbacks.
 *
 * Colour comes from the design tokens (docs/design/00-design-system.md §2). The structure is
 * neutral slate so stock is the only colour on screen; amber is kept for "below reorder point".
 */

export type ColorMode = 'real' | 'zone' | 'fill';
export type ViewMode = '3d' | 'top';
/** `fixture` selections are drawn and handled by the furniture module, not the core scene. */
export type Selection = { kind: 'slot'; ref: SlotRef } | { kind: 'rack'; id: string } | { kind: 'fixture'; id: string } | null;

export interface HoverInfo {
  rackId: string;
  ref: SlotRef | null;
  x: number;
  y: number;
}

export interface SceneCallbacks {
  onPick(sel: Selection): void;
  onHover(h: HoverInfo | null): void;
  /** Live while dragging, so the page can show why a spot is refused. */
  validate(id: string, x: number, z: number): string | null;
  onDragEnd(id: string, x: number, z: number): void;
  onDragState(s: { code: string; problem: string | null } | null): void;
}

/** What the pointer is over: a slot (and its rack), a rack, or nothing. */
export interface Pick {
  rackId: string | null;
  ref: SlotRef | null;
}

/** One touch gesture on the map, from the first finger down to the last finger up. */
interface TouchGesture {
  pts: Map<number, { x: number; y: number }>;
  t0: number;
  start: { x: number; y: number };
  moved: boolean;
  maxPts: number;
  /** Two fingers: decided after a little movement, 'tilt' (both slide up or down) or 'free'. */
  mode: 'tilt' | 'free' | null;
  acc: number;
  long: ReturnType<typeof setTimeout>;
  longFired: boolean;
  /** Pan speed of a one-finger swipe (floor metres per ms), for the fling after release. */
  vel: THREE.Vector3;
  lastT: number;
}

/**
 * Extension point for the optional map features (src/features/warehouse/labs/). Each feature
 * attaches one of these with `scene.use()` and detaches it with the returned function, so a
 * feature can be switched off at runtime or deleted without touching the core scene.
 * Pointer hooks return true to consume the event.
 */
export interface SceneExt {
  frame?(now: number): void;
  /** True while the extension animates on its own (forklifts, a pulse, a truck driving): the idle throttle stands down. */
  readonly busy?: boolean;
  afterBuild?(): void;
  afterPaint?(): void;
  /** Colour for a stocked slot; return undefined to leave it to the built-in colour modes. */
  slotColor?(c: { key: string; st: SlotStock; item: Item | undefined; rack: Rack; low: boolean }): THREE.Color | undefined;
  /** Adjusts a dragged rack's snapped position (magnets) or follows it (group drag). */
  dragMove?(rack: Rack, x: number, z: number): { x: number; z: number } | void;
  dragEnd?(): void;
  /** Racks that travel with `leadId` in a group drag (asked once when a drag starts). */
  dragGroup?(leadId: string): readonly string[] | undefined;
  pointerDown?(e: PointerEvent, pick: Pick): boolean | void;
  pointerMove?(e: PointerEvent): boolean | void;
  pointerUp?(e: PointerEvent): boolean | void;
  /** A right click that was not a pan. */
  contextMenu?(e: PointerEvent, pick: Pick): void;
  /** A touch held still on the map (~0.5 s). Return true to take it (no tap follows). */
  longPress?(pick: Pick): boolean | void;
  /**
   * A second finger arrived while this extension owns a touch: drop the stroke without applying it,
   * so the two fingers become a pinch/twist. Without it, the second finger is ignored.
   */
  pointerCancel?(): void;
  /** Canvas cursor while hovering (e.g. 'grab' over furniture); undefined leaves the core's choice. */
  cursor?(e: PointerEvent, pick: Pick): string | undefined;
  dispose?(): void;
}

const INPUT_EVENTS = ['pointerdown', 'pointermove', 'wheel', 'keydown'] as const;

export const SCENE_COLORS = {
  focus: 0x1f5eff,
  ok: 0x0f6e56,
  bad: 0xa32d2d,
  signal: 0xb9770e,
  bag: 0x0f6e56,
};

const C = {
  bg: 0xeef2f1, // mist
  ground: 0xe3e9e6,
  slab: 0xf7f9f8,
  gridMinor: 0xe1e7e4,
  gridMajor: 0xc9d3cf, // line
  wall: 0xd3dcd8,
  upright: 0x2c3843,
  beam: 0x4a5660, // ink-2
  deck: 0xc9d3cf,
  pallet: 0xb89a74,
  kraft: 0xc9a47c,
  film: 0xd9e4ea,
  medical: 0xb5463c,
  signal: 0xb9770e,
  focus: 0x1f5eff,
  bag: 0x0f6e56,
  ok: 0x0f6e56,
  bad: 0xa32d2d,
};

/** The floor, walls and sky follow the app's colour theme (G-9); the steel and the goods do not. */
const THEMED: Record<Theme, { bg: number; ground: number; slab: number; gridMinor: number; gridMajor: number; wall: number; sky: number; skyGround: number; hemi: number; sun: number }> = {
  light: { bg: 0xeef2f1, ground: 0xe3e9e6, slab: 0xf7f9f8, gridMinor: 0xe1e7e4, gridMajor: 0xc9d3cf, wall: 0xd3dcd8, sky: 0xffffff, skyGround: 0xd8e0dc, hemi: 1.6, sun: 1.9 },
  dark: { bg: 0x11181c, ground: 0x151d22, slab: 0x1f292f, gridMinor: 0x29343a, gridMajor: 0x3a474e, wall: 0x33414a, sky: 0xc4d0d4, skyGround: 0x1a2228, hemi: 1.15, sun: 1.5 },
};

const FILL_RAMP = ['#E3F1EC', '#A9D8C6', '#5FB597', '#24876A', '#0F6E56'].map((h) => new THREE.Color(h));

function fillColor(ratio: number) {
  const t = Math.min(0.9999, Math.max(0, ratio)) * (FILL_RAMP.length - 1);
  const i = Math.floor(t);
  return FILL_RAMP[i]!.clone().lerp(FILL_RAMP[i + 1]!, t - i);
}

/** Same item, same carton shade: a gentle per-item variation of kraft so neighbours read apart. */
function itemColor(item: Item | undefined) {
  const c = new THREE.Color(C.kraft);
  if (!item) return c;
  let h = 0;
  for (const ch of item.sku) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  c.offsetHSL(((h % 9) - 4) * 0.008, ((h % 3) - 1) * 0.05, ((h % 7) - 3) * 0.035);
  return c;
}

/** The map colour of an item: the one chosen for it (looks.ts), else the per-item kraft shade. */
const lookColor = (item: Item | undefined) => (item?.color ? new THREE.Color(item.color) : itemColor(item));

/**
 * A pallet of soft sacks filling the unit cube, merged into one geometry so a slot stays one mesh
 * (picking, xray and lenses see a single object). Layers alternate between a 2×2 and a 3×1
 * (lengthwise) pattern, the way sacks are interlocked on a real pallet; each sack is a heavily
 * rounded box whose top and bottom bulge like a filled bag. `small` packs more, smaller bags
 * (the inside of a shrink-wrapped bundle).
 */
function sackStack(layers: number, small: boolean) {
  const parts: THREE.BufferGeometry[] = [];
  const lh = 1 / layers;
  let seed = layers * 7 + (small ? 3 : 0);
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  for (let l = 0; l < layers; l++) {
    const [cols, rows] = small ? (l % 2 ? [4, 3] : [3, 3]) : l % 2 ? [3, 1] : [2, 2];
    const gap = small ? 0.025 : 0.035;
    const w = 1 / cols - gap;
    const d = 1 / rows - gap;
    const h = lh * 0.9;
    for (let c = 0; c < cols; c++)
      for (let r = 0; r < rows; r++) {
        const g = new RoundedBoxGeometry(w, h, d, small ? 2 : 3, Math.min(w, d, h) * 0.48);
        // Puff the faces: the middle of a sack is fuller than its seams.
        const p = g.attributes.position as THREE.BufferAttribute;
        for (let i = 0; i < p.count; i++) {
          const fx = Math.max(0, 1 - ((2 * p.getX(i)) / w) ** 2);
          const fz = Math.max(0, 1 - ((2 * p.getZ(i)) / d) ** 2);
          const fy = Math.max(0, 1 - ((2 * p.getY(i)) / h) ** 2);
          p.setY(i, p.getY(i) + Math.sign(p.getY(i)) * h * 0.16 * fx * fz);
          p.setX(i, p.getX(i) + Math.sign(p.getX(i)) * w * 0.04 * fy * fz);
          p.setZ(i, p.getZ(i) + Math.sign(p.getZ(i)) * d * 0.04 * fy * fx);
        }
        g.deleteAttribute('uv');
        g.deleteAttribute('normal');
        g.rotateY(rnd() * (small ? 0.12 : 0.08));
        g.translate(
          -0.5 + (c + 0.5) / cols + rnd() * gap * 0.8,
          -0.5 + (l + 0.5) * lh - h * 0.04,
          -0.5 + (r + 0.5) / rows + rnd() * gap * 0.8,
        );
        parts.push(g);
      }
  }
  const merged = mergeGeometries(parts)!;
  parts.forEach((g) => g.dispose());
  const out = mergeVertices(merged);
  merged.dispose();
  out.computeVertexNormals();
  return out;
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

interface SlotMesh extends THREE.Mesh {
  userData: { ref: SlotRef; rackId: string; baseY: number };
}

/** Extra room, relative to aspect, a portrait screen gets so the whole floor width fits. */
const PORTRAIT_FIT = 0.68;

export class WarehouseScene {
  private renderer: THREE.WebGLRenderer;
  private labels: CSS2DRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  private world = new THREE.Group();
  private racksGroup = new THREE.Group();
  private rackGroups = new Map<string, THREE.Group>();
  private hitboxes: THREE.Mesh[] = [];
  private slotMeshes: SlotMesh[] = [];
  private slotIndex = new Map<string, SlotMesh>();
  private pallets = new Map<string, THREE.Mesh>();
  private stock: StockMap = {};

  private geo = {
    unit: new THREE.BoxGeometry(1, 1, 1),
    carton: new RoundedBoxGeometry(1, 1, 1, 2, 0.035),
    /** Shrink-wrap film around a "wrapped" slot (a child of the slot mesh, inherits its scale). */
    film: new RoundedBoxGeometry(1.035, 1.03, 1.04, 3, 0.07),
  };
  /** Sack stacks by packaging and layer count, built on first use and shared by every slot. */
  private packGeo = new Map<string, THREE.BufferGeometry>();
  /** Outlines of reserved, empty slots, one per shape. */
  private edgeGeo = new Map<THREE.BufferGeometry, THREE.EdgesGeometry>();
  private mats = new Map<string, THREE.Material>();

  /**
   * The shape of a stocked slot. Sacks keep a believable thickness (~0.27 m, bags ~0.17 m) at any
   * fill: a fuller slot gets more layers instead of taller sacks.
   */
  private packGeometry(pack: Pack | undefined, height: number): THREE.BufferGeometry {
    if (pack !== 'bag' && pack !== 'wrapped') return this.geo.carton;
    const small = pack === 'wrapped';
    const layers = Math.max(1, Math.min(small ? 7 : 4, Math.round(height / (small ? 0.17 : 0.27))));
    const key = `${pack}:${layers}`;
    let g = this.packGeo.get(key);
    if (!g) {
      g = sackStack(layers, small);
      this.packGeo.set(key, g);
    }
    return g;
  }

  private edgesOf(g: THREE.BufferGeometry) {
    let e = this.edgeGeo.get(g);
    if (!e) {
      e = new THREE.EdgesGeometry(g, g === this.geo.carton ? 30 : 50);
      this.edgeGeo.set(g, e);
    }
    return e;
  }

  private hoverBox: THREE.Mesh;
  private selectBox: THREE.Mesh;
  private selectEdges: THREE.LineSegments;
  private pin: CSS2DObject;
  private dragShadow: THREE.Mesh;

  private layout: Layout | null = null;
  private items = new Map<string, Item>();
  private colorMode: ColorMode = 'real';
  private view: ViewMode = '3d';
  private editing = false;
  private selection: Selection = null;
  private matches: Set<string> | null = null;
  private lowItems = new Set<string>();

  private exts: SceneExt[] = [];
  private dimKeep: ((rackId: string) => boolean) | null = null;
  private dragGroupIds = new Set<string>();
  private rightDown: { x: number; y: number } | null = null;

  private raf = 0;
  private flight: { from: [THREE.Vector3, THREE.Vector3]; to: [THREE.Vector3, THREE.Vector3]; t0: number; ms: number } | null = null;
  private down: { x: number; y: number; id: number } | null = null;
  private drag: { id: string; offset: THREE.Vector3; start: THREE.Vector3; problem: string | null } | null = null;
  private hoverPending = false;
  private lastHoverKey = '';
  private resizeObs: ResizeObserver;
  /** Where the canvas waits while no screen shows the scene. */
  private parked: HTMLElement;
  private framedFor: HTMLElement | null = null;
  private offTheme: () => void = () => {};
  private reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(
    private host: HTMLElement,
    private cb: SceneCallbacks,
  ) {
    this.parked = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    // Render a little above the screen's own density (1.5× on a 1× display, never past 2×): thin rack
    // edges and pallet seams stay crisp, at under half the fill cost of the old 2-3× supersampling.
    // Without a GPU (software WebGL) the map drops to the screen's density and no shadows (render-quality.ts).
    const lite = isSoftwareRenderer(this.renderer.getContext());
    this.renderer.setPixelRatio(mapPixelRatio(window.devicePixelRatio, lite));
    this.renderer.shadowMap.enabled = !lite;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.className = 'wh-canvas';
    host.appendChild(this.renderer.domElement);

    this.labels = new CSS2DRenderer();
    this.labels.domElement.className = 'wh-labels';
    host.appendChild(this.labels.domElement);

    this.camera = new THREE.PerspectiveCamera(38, 1, 0.5, 400);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI / 2.15;
    this.controls.minDistance = 5;
    this.controls.maxDistance = 95;
    this.controls.screenSpacePanning = false;
    this.controls.zoomToCursor = true;
    // Touch belongs to the scene's own map gestures (one finger pans, pinch zooms, twist turns,
    // two fingers up/down tilt, double tap zooms in), not to OrbitControls' orbit-on-one-finger.
    this.controls.touches = { ONE: -1, TWO: -1 } as unknown as typeof this.controls.touches;
    // Any orbit, pan or zoom by the person means the view is theirs now.
    this.controls.addEventListener('start', () => (this.atHome = false));

    this.scene.background = new THREE.Color(C.bg);
    this.scene.fog = new THREE.Fog(C.bg, 90, 170);
    this.scene.add(this.world, this.racksGroup);
    this.addLights();
    this.setTheme(getTheme());
    this.offTheme = onThemeChange((t) => this.setTheme(t));

    this.hoverBox = new THREE.Mesh(
      this.geo.unit,
      new THREE.MeshBasicMaterial({ color: C.bag, transparent: true, opacity: 0.16, depthWrite: false }),
    );
    this.hoverBox.visible = false;
    this.selectBox = new THREE.Mesh(
      this.geo.unit,
      new THREE.MeshBasicMaterial({ color: C.focus, transparent: true, opacity: 0.22, depthWrite: false, depthTest: false }),
    );
    this.selectEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(this.geo.unit),
      new THREE.LineBasicMaterial({ color: C.focus, depthTest: false }),
    );
    // Drawn last and through everything: the selected cell stays findable behind other racks.
    this.selectBox.renderOrder = 10;
    this.selectEdges.renderOrder = 11;
    this.selectBox.add(this.selectEdges);
    this.selectBox.visible = false;
    this.dragShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: C.ok, transparent: true, opacity: 0.22, depthWrite: false }),
    );
    this.dragShadow.visible = false;
    const pinEl = document.createElement('div');
    pinEl.className = 'wh-pin';
    this.pin = new CSS2DObject(pinEl);
    this.pin.center.set(0.5, 1);
    this.pin.visible = false;
    this.scene.add(this.hoverBox, this.selectBox, this.dragShadow, this.pin);

    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointermove', this.onMove);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointerleave', this.onLeave);
    el.addEventListener('contextmenu', this.onContext);
    el.addEventListener('pointercancel', this.onCancel);

    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(host);
    for (const t of INPUT_EVENTS) window.addEventListener(t, this.markInput, { passive: true });
    this.resize();
    this.home(false);
    this.loop();
  }

  /* ── Moving between screens ─────────────────────────────────────────── */

  /** Moves the canvas and its labels into `container` and resumes drawing. */
  attach(container: HTMLElement): void {
    this.host = container;
    container.append(this.renderer.domElement, this.labels.domElement);
    this.resizeObs.disconnect();
    this.resizeObs.observe(container);
    this.resize();
    // A different screen frames the map for its own container; the same one keeps its camera.
    if (this.framedFor !== container) {
      this.framedFor = container;
      this.home(false);
    }
    if (!this.raf) this.loop();
  }

  /** Parks the canvas back where it was built and pauses drawing; the scene itself stays alive. */
  detach(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.resizeObs.disconnect();
    this.cancelGestures();
    this.cb.onHover(null);
    this.host = this.parked;
    this.parked.append(this.renderer.domElement, this.labels.domElement);
  }

  /** Drops any pointer gesture in flight, so the next screen starts from a clean slate. */
  private cancelGestures() {
    if (this.touch) clearTimeout(this.touch.long);
    this.touch = null;
    this.touchAt.clear();
    if (this.claimed) {
      this.claimed.ext.pointerCancel?.();
      this.claimed = null;
      this.controls.enabled = true;
    }
    if (this.drag) this.cancelDrag();
    this.down = null;
    this.rightDown = null;
    this.flight = null;
    this.fling = null;
  }

  /** Puts everything a screen may have changed back to its defaults, for the next screen. */
  resetForNextScreen(): void {
    this.setColorMode('real');
    this.setView('3d');
    this.setInsets({ left: 0, right: 0, top: 0, bottom: 0 });
    this.setHomeYard(0);
    this.framedFor = null;
  }

  /** Swaps who hears about picks, hovers and drags (the next screen's handlers). */
  setCallbacks(cb: SceneCallbacks): void {
    this.cb = cb;
  }

  /* ── Extensions ─────────────────────────────────────────────────────── */

  /** Attaches an optional feature; returns the detach function. */
  use(ext: SceneExt): () => void {
    this.exts.push(ext);
    if (this.layout) {
      ext.afterBuild?.();
      this.paintSlots();
    }
    return () => {
      this.exts = this.exts.filter((e) => e !== ext);
      ext.dispose?.();
      this.paintSlots();
    };
  }

  /** The three.js objects, for extensions that draw their own overlays. */
  get three() {
    return { scene: this.scene, camera: this.camera, controls: this.controls, renderer: this.renderer, host: this.host };
  }
  get current() {
    return { layout: this.layout, stock: this.stock, items: this.items, selection: this.selection, editing: this.editing, view: this.view };
  }
  rackObject(id: string) {
    return this.rackGroups.get(id);
  }
  slotObject(ref: SlotRef) {
    return this.slotMesh(ref);
  }
  slotWorld(ref: SlotRef) {
    return this.slotCenter(ref);
  }
  get allSlots(): readonly THREE.Mesh[] {
    return this.slotMeshes;
  }
  repaint() {
    this.paintSlots();
  }
  /** What is under a client point (slot first, then rack). */
  pickAt(clientX: number, clientY: number): Pick {
    this.setPointerXY(clientX, clientY);
    const s = this.hitSlot();
    if (s) return { rackId: s.userData.rackId, ref: s.userData.ref };
    return { rackId: this.hitRack(), ref: null };
  }
  floorAt(clientX: number, clientY: number) {
    this.setPointerXY(clientX, clientY);
    return this.floorPoint();
  }
  /** Projects a world point to stage pixels. */
  toScreen(p: THREE.Vector3) {
    const v = p.clone().project(this.camera);
    const { clientWidth: w, clientHeight: h } = this.host;
    return { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h, behind: v.z > 1 };
  }
  fly(pos: THREE.Vector3, target: THREE.Vector3, ms = 700, animate = true) {
    this.flyTo(pos, target, animate, ms);
  }
  /** True when a world point is inside the view (in front of the camera, within the canvas). */
  isOnScreen(p: THREE.Vector3): boolean {
    this.camera.updateMatrixWorld();
    const v = p.clone().project(this.camera);
    return v.z >= -1 && v.z <= 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1;
  }
  /**
   * Focus mode: racks for which `keep` answers false are dimmed and desaturated (steel, goods and
   * tag), so the racks that matter stay at full colour. `null` brings everything back.
   */
  setDim(keep: ((rackId: string) => boolean) | null): void {
    this.dimKeep = keep;
    this.applyDim();
    this.paintSlots();
  }
  isDimmed(rackId: string): boolean {
    return !!this.dimKeep && !this.dimKeep(rackId);
  }
  makeLabel(className: string, html: string, pos: THREE.Vector3) {
    return this.label(className, html, pos);
  }
  material(color: number | THREE.Color, opts: { rough?: number; metal?: number; opacity?: number } = {}) {
    return this.std(color, opts);
  }
  /** The racks moving in the current drag (empty when not dragging). */
  get dragging(): ReadonlySet<string> {
    return this.drag ? this.dragGroupIds : new Set();
  }
  get motionOk() {
    return !this.reduceMotion;
  }

  /* ── Public API ─────────────────────────────────────────────────────── */

  setData(layout: Layout, stock: StockMap, items: Item[], lowItemIds: Set<string>) {
    const firstLoad = this.layout === null;
    const floorChanged = !this.layout || this.layout.width !== layout.width || this.layout.depth !== layout.depth || this.layout.zones !== layout.zones || this.layout.docks !== layout.docks || this.layout.sites !== layout.sites;
    const racksChanged = !this.layout || this.layout.racks !== layout.racks;
    this.layout = layout;
    this.stock = stock;
    this.items = new Map(items.map((i) => [i.id, i]));
    this.lowItems = lowItemIds;
    if (floorChanged) this.buildFloor(layout);
    // Steel is rebuilt only when racks move or change; a stock or assignment change just repaints.
    if (racksChanged) this.buildRacks(layout);
    else this.paintSlots();
    this.applySelection();
    if (firstLoad) this.home(false);
  }

  setColorMode(m: ColorMode) {
    this.colorMode = m;
    this.paintSlots();
  }

  setEditing(on: boolean) {
    const changed = on !== this.editing;
    this.editing = on;
    // Re-frame for (or after) the build bar, unless the person has moved the camera themselves.
    if (changed && this.atHome && this.layout) this.home(true);
    this.hoverBox.visible = false;
    for (const hb of this.hitboxes) (hb.material as THREE.MeshBasicMaterial).opacity = on ? 0.06 : 0;
    this.renderer.domElement.style.cursor = '';
  }

  setView(v: ViewMode) {
    this.view = v;
    this.controls.enableRotate = v === '3d';
    this.home(true);
  }

  setSelection(sel: Selection) {
    this.selection = sel;
    this.applySelection();
  }

  setMatches(refs: SlotRef[] | null) {
    this.matches = refs ? new Set(refs.map(slotKey)) : null;
    this.paintSlots();
  }

  /** Metres in front of the building that `home()` also keeps in frame (the ramps and the trucks standing at them). */
  private homeYard = 0;

  setHomeYard(metres: number) {
    if (metres === this.homeYard) return;
    this.homeYard = metres;
    if (this.atHome) this.home(true);
  }

  home(animate = true) {
    if (!this.layout) {
      this.camera.position.set(8, 30, 48);
      this.controls.target.set(20, 0, 12);
      return;
    }
    const { width: w } = this.layout;
    const d = this.layout.depth + this.homeYard;
    const target = new THREE.Vector3(w / 2, 0, d / 2);
    const { aspect, frac } = this.frame();
    // A combined layout (several buildings in a row) gets a little margin and only a single
    // building's worth of sideways skew, so the nearest building is not pushed off the edge.
    const combined = !!this.layout.sites;
    // In 3D the framing is tight (the near floor runs off the bottom edge) so racks and their contents
    // read large; from above the whole floor, walls included, stays clear of the search and switches.
    // A portrait screen (a phone) is framed by the floor's width, and the near edge of a 3D floor is
    // wider on screen than its middle: a little margin, and less sideways skew, keep both walls in.
    const portrait = aspect < 1;
    const base = combined ? 1.08 : this.view === 'top' || portrait ? 1.08 : 0.94;
    // The vertical field of view is what the camera distance is derived from, so on a portrait screen the
    // width has to be divided by the (narrow) aspect again to keep both walls inside the frame.
    const margin = portrait ? PORTRAIT_FIT / Math.max(0.35, aspect) : 1;
    // Turned (phone, from above): the long side of the floor runs down the screen, so a wide floor
    // fills a tall portrait view instead of floating in the middle of it. The yard in front of the
    // building is then the sideways extent and keeps the narrow-screen margin; the floor's length does not.
    const turned = this.isTurned(w, d, aspect);
    this.setZoneTagsTurned(turned);
    // Straight down there is no near edge to widen, so a turned floor only keeps a thin margin (the yard
    // beyond the ramps' bays, framed for trucks backing in, is air on that side already).
    const span = turned ? (Math.max((d / aspect) * 1.07, w) * 1.05) / frac : (Math.max(w / aspect, d) * base * margin) / frac;
    const skew = (combined ? Math.min(w, 40) : w) * 0.24 * Math.min(1, aspect);
    // In edit mode the build bar covers the bottom of the stage: frame a little wider and look a
    // little further forward, so the front wall and its docks stay above the bar.
    const k = this.editing ? 1.12 : 1;
    const lift = this.editing ? d * 0.12 : 0;
    target.z += lift;
    const pos =
      this.view === 'top'
        ? new THREE.Vector3(w / 2, span * k * 1.3 + 4, d / 2 + lift).add(this.topEps(turned))
        : new THREE.Vector3(w / 2 - skew, span * k * 1.05, d / 2 + lift + span * k * 1.22);
    // A narrow screen needs more distance than the usual zoom-out limit allows: widen the limit rather than crop the floor.
    this.controls.maxDistance = Math.max(this.controls.maxDistance, pos.distanceTo(target) * 1.1);
    // Phone, from above: the floor is framed by its width, so it is shorter than the free part of the
    // screen. It goes up to sit just under the search and chips, as a map app's content does; the
    // spare height collects at the bottom, where the round buttons and the sheet's peek live.
    const [p, t] = this.turn && this.view === 'top' ? this.lifted(pos, target, this.topSlack(pos, target, turned ? w : d)) : [pos, target];
    this.flyTo(p, t, animate);
    // One building's whole-floor view always keeps its labels (a narrow phone frames from further away).
    this.homeDistance = combined ? 0 : pos.distanceTo(target);
    this.atHome = true;
  }

  private turn = false;
  /** Phone layout: from above, a wide floor is shown turned a quarter so it fills a portrait view. */
  setTurn(on: boolean) {
    if (this.turn === on) return;
    this.turn = on;
    if (this.atHome) this.home(true);
  }
  private isTurned(w: number, d: number, aspect: number) {
    return this.turn && this.view === 'top' && !this.layout?.sites && aspect < 1 && w > d * 1.1;
  }
  /**
   * The camera hangs a hair to one side of the point it looks at (a straight-down view has no
   * "up"): the side picks which way the map is turned. Kept while turned, so a flight never spins it.
   */
  private topEps(turned = this.isTurned(this.layout?.width ?? 0, this.layout?.depth ?? 0, this.frame().aspect)) {
    return turned ? new THREE.Vector3(0.01, 0, 0) : new THREE.Vector3(0, 0, 0.01);
  }

  /** True while the camera shows the whole floor as `home()` framed it (cleared by orbit/pan/zoom). */
  private atHome = false;

  /**
   * Shifts a camera pose so its target shows `liftPx` above the centre of the uncovered view, keeping
   * the distance and angle (a phone's half-open details sheet covers more than the camera's insets).
   */
  private lifted(pos: THREE.Vector3, target: THREE.Vector3, liftPx: number): [THREE.Vector3, THREE.Vector3] {
    if (!liftPx) return [pos, target];
    const fh = this.host.clientHeight + Math.abs(this.insets.top - this.insets.bottom);
    if (!fh) return [pos, target];
    const perPx = (2 * pos.distanceTo(target) * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / fh;
    const dir = target.clone().sub(pos).normalize();
    const right = dir.clone().cross(this.camera.up).normalize();
    const shift = right.cross(dir).normalize().multiplyScalar(-liftPx * perPx);
    return [pos.clone().add(shift), target.clone().add(shift)];
  }

  /** Pixels a floor `extent` metres tall (on screen) would leave free above it if centred in the uncovered view; 0 when it fills it. */
  private topSlack(pos: THREE.Vector3, target: THREE.Vector3, extent: number) {
    const fh = this.host.clientHeight + Math.abs(this.insets.top - this.insets.bottom);
    const free = this.host.clientHeight - this.insets.top - this.insets.bottom;
    if (!fh || free <= 0) return 0;
    const perPx = (2 * pos.distanceTo(target) * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / fh;
    // The walls stand ~0.3 m outside the floor and lean outward a little in perspective; 10 px of air stays above them.
    const floorPx = (extent + 1) / perPx;
    return Math.max(0, Math.round((free - floorPx) / 2 - 10));
  }

  /** Pans (no zoom, no turn) so the selection sits in the middle of the view, `liftPx` above it. */
  centerOn(sel: Selection, liftPx = 0) {
    let c: THREE.Vector3 | null = null;
    if (sel?.kind === 'slot') c = this.slotCenter(sel.ref) ?? null;
    else if (sel?.kind === 'rack') {
      const r = this.rack(sel.id);
      if (r) c = new THREE.Vector3(r.x, 0, r.z);
    }
    if (!c) return;
    const off = this.camera.position.clone().sub(this.controls.target);
    const [pos, target] = this.lifted(c.clone().add(off), c, liftPx);
    this.flyTo(pos, target, true, 420);
  }

  focusSlot(ref: SlotRef, liftPx = 0) {
    const c = this.slotCenter(ref);
    if (!c) return;
    const rack = this.rack(ref.rackId)!;
    // Stand in the aisle in front of the slot, on whichever side the camera already is.
    const side = rack.rot === 0 ? Math.sign(this.camera.position.z - rack.z) || 1 : Math.sign(this.camera.position.x - rack.x) || 1;
    const dir = rack.rot === 0 ? new THREE.Vector3(0, 0, side) : new THREE.Vector3(side, 0, 0);
    const pos =
      this.view === 'top'
        ? new THREE.Vector3(c.x, 22, c.z).add(this.topEps())
        : // Above the rack tops and a little to the side, so the neighbouring row never fills the view.
          new THREE.Vector3(c.x, 0, c.z).add(dir.multiplyScalar(9)).add(new THREE.Vector3(rack.rot === 0 ? -4 : 0, 16, rack.rot === 0 ? 0 : -4));
    this.flyTo(...this.lifted(pos, c, liftPx), true);
  }

  focusRack(id: string, liftPx = 0) {
    const r = this.rack(id);
    if (!r) return;
    const target = new THREE.Vector3(r.x, (r.levels * LEVEL_H) / 2, r.z);
    const len = r.bays * BAY_W;
    const pos =
      this.view === 'top'
        ? new THREE.Vector3(r.x, len * 1.6 + 10, r.z).add(this.topEps())
        : r.rot === 0
          ? new THREE.Vector3(r.x - len * 0.35, 7 + r.levels, r.z + len * 0.95 + 4)
          : new THREE.Vector3(r.x + len * 0.95 + 4, 7 + r.levels, r.z + len * 0.35);
    this.flyTo(...this.lifted(pos, target, liftPx), true);
  }

  focusZone(id: string) {
    const z = this.layout?.zones.find((x) => x.id === id);
    if (z) this.focusArea(z.x, z.z, z.x + z.w, z.z + z.d);
  }

  /** Frames a floor rectangle (a zone, a group of racks). */
  focusArea(minX: number, minZ: number, maxX: number, maxZ: number) {
    const target = new THREE.Vector3((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
    const { aspect, frac } = this.frame();
    const span = Math.max((maxX - minX) / aspect, maxZ - minZ, 4) / frac;
    const pos =
      this.view === 'top'
        ? new THREE.Vector3(target.x, span * 1.6 + 6, target.z).add(this.topEps())
        : new THREE.Vector3(target.x - span * 0.3, span * 1.1 + 4, target.z + span * 1.25);
    this.flyTo(pos, target, true);
  }

  zoom(factor: number) {
    const off = this.camera.position.clone().sub(this.controls.target).multiplyScalar(factor);
    const len = THREE.MathUtils.clamp(off.length(), this.controls.minDistance, this.controls.maxDistance);
    this.flyTo(this.controls.target.clone().add(off.setLength(len)), this.controls.target.clone(), true, 260);
  }

  /** Zooms by `factor` towards (or away from) the floor point under a screen position. */
  zoomAt(clientX: number, clientY: number, factor: number) {
    const m = this.floorAt(clientX, clientY) ?? this.controls.target.clone();
    const k = this.clampZoom(factor);
    const pos = m.clone().add(this.camera.position.clone().sub(m).multiplyScalar(k));
    const target = m.clone().add(this.controls.target.clone().sub(m).multiplyScalar(k));
    this.flyTo(pos, target, true, 280);
  }

  /** Repaints the floor, walls, sky and light for the light or dark theme. */
  setTheme(t: Theme) {
    const p = THEMED[t];
    const changed = C.bg !== p.bg;
    Object.assign(C, { bg: p.bg, ground: p.ground, slab: p.slab, gridMinor: p.gridMinor, gridMajor: p.gridMajor, wall: p.wall });
    (this.scene.background as THREE.Color).set(p.bg);
    if (this.scene.fog instanceof THREE.Fog) this.scene.fog.color.set(p.bg);
    for (const o of this.scene.children) {
      if (o instanceof THREE.HemisphereLight) {
        o.color.set(p.sky);
        o.groundColor.set(p.skyGround);
        o.intensity = p.hemi;
      } else if (o instanceof THREE.DirectionalLight) o.intensity = p.sun;
    }
    if (changed && this.layout) {
      this.buildFloor(this.layout);
      this.applySelection();
    }
  }

  dispose() {
    for (const t of INPUT_EVENTS) window.removeEventListener(t, this.markInput);
    this.offTheme();
    cancelAnimationFrame(this.raf);
    for (const e of this.exts) e.dispose?.();
    this.exts = [];
    this.resizeObs.disconnect();
    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this.onDown);
    el.removeEventListener('pointercancel', this.onCancel);
    if (this.touch) clearTimeout(this.touch.long);
    el.removeEventListener('pointermove', this.onMove);
    el.removeEventListener('pointerup', this.onUp);
    el.removeEventListener('pointerleave', this.onLeave);
    el.removeEventListener('contextmenu', this.onContext);
    this.controls.dispose();
    this.clearGroup(this.racksGroup);
    this.clearGroup(this.world);
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) {
        o.geometry.dispose();
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
      }
      if (o instanceof CSS2DObject) o.element.remove();
    });
    Object.values(this.geo).forEach((g) => g.dispose());
    this.packGeo.forEach((g) => g.dispose());
    this.edgeGeo.forEach((g) => g.dispose());
    this.mats.forEach((m) => m.dispose());
    this.renderer.dispose();
    el.remove();
    this.labels.domElement.remove();
  }

  /* ── Building ───────────────────────────────────────────────────────── */

  private addLights() {
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xd8e0dc, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.9);
    sun.position.set(-14, 34, 26);
    sun.target.position.set(20, 0, 12);
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    sun.shadow.camera.left = -34;
    sun.shadow.camera.right = 34;
    sun.shadow.camera.top = 26;
    sun.shadow.camera.bottom = -26;
    sun.shadow.camera.far = 120;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    sun.shadow.radius = 4;
    this.scene.add(sun, sun.target);
  }

  private mat(key: string, make: () => THREE.Material) {
    let m = this.mats.get(key);
    if (!m) {
      m = make();
      this.mats.set(key, m);
    }
    return m;
  }

  private std(color: number | THREE.Color, opts: { rough?: number; metal?: number; opacity?: number } = {}) {
    const c = color instanceof THREE.Color ? color : new THREE.Color(color);
    const key = `std:${c.getHexString()}:${opts.rough ?? 0.8}:${opts.metal ?? 0}:${opts.opacity ?? 1}`;
    return this.mat(
      key,
      () =>
        new THREE.MeshStandardMaterial({
          color: c,
          roughness: opts.rough ?? 0.8,
          metalness: opts.metal ?? 0,
          transparent: (opts.opacity ?? 1) < 1,
          opacity: opts.opacity ?? 1,
          depthWrite: (opts.opacity ?? 1) === 1,
        }),
    );
  }

  private box(w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number, shadow = true) {
    const m = new THREE.Mesh(this.geo.unit, mat);
    m.scale.set(w, h, d);
    m.position.set(x, y, z);
    m.castShadow = shadow;
    m.receiveShadow = true;
    return m;
  }

  private clearGroup(g: THREE.Group) {
    g.traverse((o) => {
      if (o instanceof CSS2DObject) o.element.remove();
      if ((o instanceof THREE.Mesh || o instanceof THREE.LineSegments || o instanceof THREE.LineLoop) && o.userData.ownGeo) {
        // "own" objects were built for this group alone: free their geometry and material with it.
        o.geometry.dispose();
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m: THREE.Material) => {
          if (![...this.mats.values()].includes(m)) m.dispose();
        });
      }
    });
    g.clear();
  }

  private label(className: string, html: string, pos: THREE.Vector3) {
    const el = document.createElement('div');
    el.className = className;
    el.innerHTML = html;
    const o = new CSS2DObject(el);
    o.position.copy(pos);
    return o;
  }

  /** Each zone's name tag, re-placed when the phone turns the map a quarter (see `placeZoneTag`). */
  private zoneTags: { tag: CSS2DObject; zone: Layout['zones'][number] }[] = [];
  private zoneTagsTurned = false;

  /**
   * A zone's name sits inside the zone, in the aisle along its edge (labels cannot hide behind racks).
   * Upright: the front-left corner, the text running right along the front edge. Turned (phone, from
   * above: +x runs down the screen, +z to the left): the corner that shows at the top right, the text
   * running left, the way Hebrew reads, so a narrow zone's name does not spill into its neighbour's.
   */
  private placeZoneTag(tag: CSS2DObject, z: Layout['zones'][number]) {
    if (this.zoneTagsTurned) {
      tag.position.set(z.x + 0.35, 0.02, z.z + 0.35);
      tag.center.set(1, 0);
    } else {
      tag.position.set(z.x + 0.4, 0.02, z.z + z.d - 0.3);
      tag.center.set(0, 1);
    }
  }

  private setZoneTagsTurned(on: boolean) {
    if (on === this.zoneTagsTurned) return;
    this.zoneTagsTurned = on;
    for (const { tag, zone } of this.zoneTags) this.placeZoneTag(tag, zone);
  }

  private buildFloor(l: Layout) {
    this.clearGroup(this.world);
    this.zoneTags = [];
    this.dockTags = [];
    const W = l.width;
    const D = l.depth;

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(W * 6, D * 8).rotateX(-Math.PI / 2), this.std(C.ground, { rough: 1 }));
    ground.userData.ownGeo = true;
    ground.position.set(W / 2, -0.02, D / 2);
    ground.receiveShadow = true;
    this.world.add(ground);

    // A combined layout draws each warehouse as its own building; a normal one is a single site.
    const sites = l.sites ?? [{ id: '', name: '', x: 0, w: W, d: D }];
    for (const site of sites) {
      // Docks carry global x: each building gets the openings that fall inside its own strip.
      const docks = l.sites ? l.docks.filter((k) => k.x >= site.x && k.x <= site.x + site.w) : l.docks;
      this.buildSiteFloor(site.x, site.w, site.d, docks);
      if (l.sites) {
        // Back-left corner, behind the back wall and above rack-top height, so it reads above the
        // building and never sits under (or among the labels of) its racks.
        const tag = this.label('wh-site', site.name, new THREE.Vector3(site.x, 9, -1));
        tag.center.set(0, 1);
        this.world.add(tag);
      }
    }

    for (const z of l.zones) {
      const color = new THREE.Color(z.color);
      const tint = new THREE.Mesh(
        new THREE.PlaneGeometry(z.w, z.d).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.07, depthWrite: false }),
      );
      tint.userData.ownGeo = true;
      tint.position.set(z.x + z.w / 2, 0.004, z.z + z.d / 2);
      const pts = [0, 0, z.w, 0, z.w, z.d, 0, z.d].reduce<THREE.Vector3[]>((a, _, i, arr) => {
        if (i % 2 === 0) a.push(new THREE.Vector3(z.x + arr[i]!, 0.006, z.z + arr[i + 1]!));
        return a;
      }, []);
      const edge = new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineDashedMaterial({ color, dashSize: 0.5, gapSize: 0.35, transparent: true, opacity: 0.7 }),
      );
      edge.computeLineDistances();
      edge.userData.ownGeo = true;
      const tag = this.label('wh-zone', `<span class="wh-zone-dot" style="background:${z.color}"></span>${z.name}`, new THREE.Vector3());
      this.zoneTags.push({ tag, zone: z });
      this.placeZoneTag(tag, z);
      this.world.add(tint, edge, tag);
    }

    this.fitView(l);
  }

  /** One building's floor: slab, grid, low walls with dock openings, aprons and dock labels. */
  private buildSiteFloor(X: number, W: number, D: number, docks: Layout['docks']) {
    const slab = this.box(W, 0.04, D, this.std(C.slab, { rough: 0.95 }), X + W / 2, -0.02, D / 2, false);
    this.world.add(slab);

    // 1 m grid, every 5th line stronger: reads as a plan at any zoom.
    const minor: number[] = [];
    const major: number[] = [];
    for (let x = 0; x <= W; x++) (x % 5 ? minor : major).push(X + x, 0.002, 0, X + x, 0.002, D);
    for (let z = 0; z <= D; z++) (z % 5 ? minor : major).push(X, 0.002, z, X + W, 0.002, z);
    for (const [pts, color] of [
      [minor, C.gridMinor],
      [major, C.gridMajor],
    ] as const) {
      const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color }));
      lines.userData.ownGeo = true;
      this.world.add(lines);
    }

    // Low perimeter walls with openings at the docks (front wall, z = depth).
    const wallH = 0.9;
    const t = 0.25;
    const wm = this.std(C.wall, { rough: 0.9 });
    this.world.add(this.box(W + t * 2, wallH, t, wm, X + W / 2, wallH / 2, -t / 2));
    this.world.add(this.box(t, wallH, D, wm, X - t / 2, wallH / 2, D / 2));
    this.world.add(this.box(t, wallH, D, wm, X + W + t / 2, wallH / 2, D / 2));
    const doorW = 3;
    const cuts = [...docks].sort((a, b) => a.x - b.x);
    let from = X - t;
    for (const dock of cuts) {
      const a = dock.x - doorW / 2;
      if (a > from) this.world.add(this.box(a - from, wallH, t, wm, (from + a) / 2, wallH / 2, D + t / 2));
      from = dock.x + doorW / 2;
      const apron = this.box(doorW, 0.012, 2.2, this.std(C.signal, { rough: 1, opacity: 0.18 }), dock.x, 0.006, D + 1.1, false);
      this.world.add(apron);
      // A sign on the door opening itself: out of the bay in front (where a truck stands, or the
      // shipping view's "+" waits) and in the aisle between the wall and the zones behind it.
      const sign = this.label('wh-dock', dock.label, new THREE.Vector3(dock.x, 0.95, D + 0.12));
      this.dockTags.push(sign);
      this.world.add(sign);
    }
    if (from < X + W + t) this.world.add(this.box(X + W + t - from, wallH, t, wm, (from + X + W + t) / 2, wallH / 2, D + t / 2));
  }

  /**
   * Sizes the sun's shadow box, the zoom-out limit and the fog to the layout: one floor or a
   * combined strip of several buildings, the shadow box is fitted to it and the fog/zoom range
   * scales with its size (the values are tuned for a ~40 m floor and never shrink below that).
   */
  private fitView(l: Layout) {
    const sun = this.scene.children.find((o): o is THREE.DirectionalLight => o instanceof THREE.DirectionalLight);
    const fog = this.scene.fog instanceof THREE.Fog ? this.scene.fog : null;
    const cam = sun?.shadow.camera;
    const W = l.width;
    const D = l.depth;
    if (sun && cam) {
      // Same sun direction as the default (offset from its target), re-centred on the layout.
      const centre = new THREE.Vector3(W / 2, 0, D / 2);
      sun.target.position.copy(centre);
      sun.position.copy(centre).add(new THREE.Vector3(-34, 34, 14));
      sun.updateMatrixWorld();
      sun.target.updateMatrixWorld();
      sun.shadow.updateMatrices(sun);
      // Fit the box to the floor (plus rack height and a margin) as the light sees it.
      const view = cam.matrixWorldInverse;
      const m = 4;
      const box = new THREE.Box3();
      for (const x of [-m, W + m]) for (const y of [0, 8]) for (const z of [-m, D + m]) box.expandByPoint(new THREE.Vector3(x, y, z).applyMatrix4(view));
      cam.left = box.min.x;
      cam.right = box.max.x;
      cam.bottom = box.min.y;
      cam.top = box.max.y;
      cam.near = Math.max(0.5, -box.max.z - 10);
      cam.far = -box.min.z + 10;
      cam.updateProjectionMatrix();
    }
    const k = Math.max(1, Math.max(W, D) / 40);
    this.controls.maxDistance = 95 * k;
    this.lodScale = k;
    if (fog) [fog.near, fog.far] = [90 * k, 170 * k];
    this.camera.far = Math.max(400, 170 * k + 60);
    this.camera.updateProjectionMatrix();
  }

  private buildRacks(l: Layout) {
    this.clearGroup(this.racksGroup);
    this.rackGroups.clear();
    this.hitboxes = [];
    this.slotMeshes = [];
    this.slotIndex.clear();
    this.pallets.clear();
    for (const r of l.racks) {
      const g = this.buildRack(r);
      this.rackGroups.set(r.id, g);
      this.racksGroup.add(g);
    }
    this.applyDim();
    for (const e of this.exts) e.afterBuild?.();
    this.paintSlots();
  }

  /** Swaps the steel of every rack to its faded twin (or back) for the current focus; slots follow in paintSlots. */
  private applyDim() {
    for (const [id, g] of this.rackGroups) {
      const off = this.isDimmed(id);
      g.traverse((o) => {
        if (o instanceof CSS2DObject) {
          if (o.userData.rackTag) o.element.style.opacity = off ? '0.3' : '';
          return;
        }
        if (!(o instanceof THREE.Mesh || o instanceof THREE.LineSegments) || o.userData.rackId || o.userData.film || Array.isArray(o.material)) return;
        const full = (o.userData.fullMat as THREE.Material | undefined) ?? o.material;
        o.userData.fullMat = full;
        o.material = off ? this.fadedOf(full) : full;
      });
    }
  }

  private fadedOf(m: THREE.Material) {
    return this.mat(`faded:${m.uuid}`, () => {
      const c = m.clone() as THREE.Material & { color?: THREE.Color };
      if (c.color) {
        const hsl = { h: 0, s: 0, l: 0 };
        c.color.getHSL(hsl);
        c.color.setHSL(hsl.h, hsl.s * 0.15, hsl.l * 0.85 + 0.12);
      }
      c.transparent = true;
      c.opacity = m.opacity * 0.35;
      c.depthWrite = false;
      return c;
    });
  }

  /** Rack geometry is built along local +x (bays) and rotated as a whole. */
  private buildRack(r: Rack) {
    const g = new THREE.Group();
    g.position.set(r.x, 0, r.z);
    g.rotation.y = r.rot === 90 ? -Math.PI / 2 : 0;
    g.userData.rackId = r.id;
    const len = r.bays * BAY_W;
    const x0 = -len / 2;
    const isRack = r.kind === 'rack';
    const H = isRack ? r.levels * LEVEL_H + 0.15 : r.levels * 1.05;

    if (isRack) {
      const up = this.std(C.upright, { rough: 0.55, metal: 0.35 });
      const beam = this.std(C.beam, { rough: 0.5, metal: 0.3 });
      const deck = this.std(C.deck, { rough: 0.7, metal: 0.2 });
      for (let i = 0; i <= r.bays; i++)
        for (const s of [-1, 1]) g.add(this.box(0.08, H, 0.08, up, x0 + i * BAY_W, H / 2, (s * (RACK_D - 0.08)) / 2));
      for (let lv = 1; lv <= r.levels; lv++) {
        const y = (lv - 1) * LEVEL_H + (lv === 1 ? 0.12 : 0);
        if (lv > 1) for (const s of [-1, 1]) g.add(this.box(len, 0.1, 0.05, beam, 0, y, (s * (RACK_D - 0.05)) / 2));
        g.add(this.box(len - 0.04, 0.025, RACK_D - 0.1, deck, 0, y + 0.06, 0, false));
      }
    } else {
      // Floor block: painted bay lines instead of steel.
      const pts: number[] = [];
      for (let i = 0; i <= r.bays; i++) pts.push(x0 + i * BAY_W, 0.008, -RACK_D / 2, x0 + i * BAY_W, 0.008, RACK_D / 2);
      pts.push(x0, 0.008, -RACK_D / 2, -x0, 0.008, -RACK_D / 2, x0, 0.008, RACK_D / 2, -x0, 0.008, RACK_D / 2);
      const lines = new THREE.LineSegments(
        new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)),
        new THREE.LineBasicMaterial({ color: C.signal }),
      );
      lines.userData.ownGeo = true;
      g.add(lines);
    }

    const hit = new THREE.Mesh(
      this.geo.unit,
      new THREE.MeshBasicMaterial({ color: C.bag, transparent: true, opacity: this.editing ? 0.06 : 0, depthWrite: false }),
    );
    hit.scale.set(len + 0.1, H + 0.1, RACK_D + 0.1);
    hit.position.y = H / 2;
    hit.userData.rackId = r.id;
    g.add(hit);
    this.hitboxes.push(hit);

    for (const s of slotsOf(r)) {
      const m = new THREE.Mesh(this.geo.carton) as unknown as SlotMesh;
      const baseY = isRack ? (s.level - 1) * LEVEL_H + (s.level === 1 ? 0.12 : 0) + 0.075 : (s.level - 1) * 1.05;
      m.userData = { ref: s, rackId: r.id, baseY };
      m.receiveShadow = true;
      m.position.set(x0 + (s.bay - 0.5) * BAY_W, 0, 0);
      g.add(m);
      this.slotMeshes.push(m);
      this.slotIndex.set(slotKey(s), m);
      if (s.level === 1 || !isRack) {
        const pal = this.box(1.2, 0.13, 0.95, this.std(C.pallet, { rough: 0.9 }), m.position.x, baseY + 0.065, 0);
        this.pallets.set(slotKey(s), pal);
        g.add(pal);
      }
    }

    const tag = this.label('wh-rack', r.code, new THREE.Vector3(0, H + 0.45, 0));
    tag.userData.rackTag = r.id;
    g.add(tag);
    return g;
  }

  /** Recolour (and resize) every slot for the current mode, search and stock. */
  private paintSlots() {
    if (!this.layout) return;
    const stock = this.stock;
    const racks = new Map(this.layout.racks.map((r) => [r.id, r]));
    for (const m of this.slotMeshes) {
      const key = slotKey(m.userData.ref);
      const st = stock[key];
      const rack = racks.get(m.userData.rackId);
      const baseY = m.userData.baseY;
      const palletH = m.userData.ref.level === 1 || rack?.kind === 'floor' ? 0.13 : 0;
      const pallet = this.pallets.get(key);
      const maxH = rack?.kind === 'floor' ? 0.85 : LEVEL_H - 0.42;
      if (!st || !rack) {
        const reservedFor = this.layout.assign[key];
        const dim = (this.matches !== null && !this.matches.has(key)) || this.isDimmed(rack?.id ?? '');
        if (pallet) pallet.visible = false;
        m.castShadow = false;
        this.slotFilm(m, null);
        if (reservedFor && rack && !dim) {
          // A placeholder: the slot is kept for this product even with nothing in stock. A faint
          // full-height volume in its colour and packaging, outlined so it reads as empty.
          const item = this.items.get(reservedFor);
          const color = lookColor(item);
          m.geometry = this.packGeometry(item?.pack, maxH);
          m.material = this.std(color, { rough: 1, opacity: 0.18 });
          m.scale.set(1.12, maxH, 0.88);
          m.position.y = baseY + maxH / 2;
          this.slotOutline(m, color);
          continue;
        }
        // The whole cell stays pickable; a free slot is not drawn at all.
        this.slotOutline(m, null);
        m.geometry = this.geo.carton;
        m.material = this.mat('empty', () => new THREE.MeshBasicMaterial({ visible: false }));
        m.scale.set(BAY_W - 0.15, LEVEL_H - 0.3, RACK_D - 0.15);
        m.position.y = baseY + (LEVEL_H - 0.3) / 2;
        continue;
      }
      this.slotOutline(m, null);
      if (pallet) pallet.visible = true;
      const ratio = st.qty / st.capacity;
      const h = 0.18 + (maxH - 0.18) * Math.min(1, ratio);
      m.scale.set(1.12, h, 0.88);
      m.position.y = baseY + palletH + h / 2;
      m.castShadow = true;

      const item = this.items.get(st.itemId);
      const pack = item?.pack ?? 'carton';
      m.geometry = this.packGeometry(pack, h);
      const low = this.lowItems.has(st.itemId);
      let color: THREE.Color | undefined;
      for (const e of this.exts) color ??= e.slotColor?.({ key, st, item, rack, low });
      if (color) {
        /* an extension (a lens) decided */
      } else if (this.colorMode === 'fill') color = low ? new THREE.Color(C.signal) : fillColor(ratio);
      else if (this.colorMode === 'zone') {
        const zc = this.layout.zones.find((z) => z.id === rack.zoneId)?.color ?? '#9DAAA4';
        color = new THREE.Color(zc).lerp(new THREE.Color(0xffffff), 0.12);
      } else color = lookColor(item);

      const faded = this.isDimmed(rack.id);
      if (faded) {
        const hsl = { h: 0, s: 0, l: 0 };
        color.getHSL(hsl);
        color = new THREE.Color().setHSL(hsl.h, hsl.s * 0.15, hsl.l * 0.85 + 0.12);
      }
      const dim = (this.matches !== null && !this.matches.has(key)) || faded;
      // Woven sacks are matt; nylon bags under film a little glossier than cardboard.
      const rough = pack === 'bag' ? 0.97 : pack === 'wrapped' ? 0.62 : 0.85;
      m.material = this.std(color, { rough, opacity: faded ? 0.35 : dim ? 0.12 : 1 });
      m.castShadow = !dim;
      this.slotFilm(m, pack === 'wrapped' ? (dim ? 'dim' : 'on') : null);
    }
    for (const e of this.exts) e.afterPaint?.();
  }

  /**
   * The shrink-wrap film of a "wrapped" slot: a child of the slot mesh, so it follows its scale and
   * is hidden with it. Raycasts are non-recursive, so the film is never picked.
   */
  private slotFilm(m: SlotMesh, state: 'on' | 'dim' | null) {
    let film = m.children.find((c) => c.userData.film) as THREE.Mesh | undefined;
    if (!state) {
      if (film) film.visible = false;
      return;
    }
    if (!film) {
      film = new THREE.Mesh(this.geo.film);
      film.userData.film = true;
      film.position.y = 0.012;
      film.renderOrder = 1;
      m.add(film);
    }
    film.visible = true;
    film.material = this.mat(
      `film:${state}`,
      () =>
        // A milky, glossy haze: enough white to read as film over any product colour.
        new THREE.MeshPhysicalMaterial({
          color: 0xf3f8fc,
          emissive: 0x1c252c,
          roughness: 0.22,
          metalness: 0,
          clearcoat: 1,
          clearcoatRoughness: 0.08,
          transparent: true,
          opacity: state === 'dim' ? 0.05 : 0.46,
          depthWrite: false,
        }),
    );
  }

  /** The thin outline of a reserved, empty slot, in the product's colour (shape follows the slot's geometry). */
  private slotOutline(m: SlotMesh, color: THREE.Color | null) {
    let line = m.children.find((c) => c.userData.outline) as THREE.LineSegments | undefined;
    if (!color) {
      if (line) line.visible = false;
      return;
    }
    if (!line) {
      line = new THREE.LineSegments();
      line.userData.outline = true;
      m.add(line);
    }
    line.visible = true;
    line.geometry = this.edgesOf(m.geometry);
    // A shade darker than the fill so a light colour still draws a visible edge on the pale floor.
    const edge = color.clone().offsetHSL(0, 0, -0.14);
    line.material = this.mat(`outline:${edge.getHexString()}`, () => new THREE.LineBasicMaterial({ color: edge, transparent: true, opacity: 0.8 }));
  }

  /* ── Selection, pin, hover ──────────────────────────────────────────── */

  private rack(id: string) {
    return this.layout?.racks.find((r) => r.id === id);
  }

  private slotMesh(ref: SlotRef) {
    return this.slotIndex.get(slotKey(ref));
  }

  private slotCenter(ref: SlotRef) {
    const m = this.slotMesh(ref);
    if (!m) return null;
    return m.getWorldPosition(new THREE.Vector3());
  }

  private fitBox(target: THREE.Mesh, obj: THREE.Object3D, pad = 0.06) {
    obj.updateWorldMatrix(true, false);
    const b = new THREE.Box3().setFromObject(obj);
    const size = b.getSize(new THREE.Vector3()).addScalar(pad * 2);
    target.position.copy(b.getCenter(new THREE.Vector3()));
    target.scale.copy(size);
    target.rotation.set(0, 0, 0);
  }

  private applySelection() {
    const sel = this.selection;
    this.selectBox.visible = false;
    this.pin.visible = false;
    for (const g of this.rackGroups.values())
      g.traverse((o) => {
        if (o instanceof CSS2DObject && o.userData.rackTag) o.element.classList.toggle('is-active', sel?.kind === 'rack' && sel.id === o.userData.rackTag);
      });
    if (!sel || !this.layout) return;
    if (sel.kind === 'slot') {
      const m = this.slotMesh(sel.ref);
      const rack = this.rack(sel.ref.rackId);
      if (!m || !rack) return;
      // Fit to the whole bay cell, not the carton, so an empty slot can be selected too.
      const cell = new THREE.Object3D();
      m.parent!.add(cell);
      cell.position.set(m.position.x, 0, 0);
      const baseY = m.userData.baseY;
      const cellH = rack.kind === 'floor' ? 1.0 : LEVEL_H - 0.16;
      const holder = new THREE.Mesh(this.geo.unit);
      holder.scale.set(BAY_W - 0.1, cellH, RACK_D);
      holder.position.y = baseY + cellH / 2 + 0.04;
      cell.add(holder);
      this.fitBox(this.selectBox, holder, 0.02);
      m.parent!.remove(cell);
      this.selectBox.visible = true;
      this.pin.element.innerHTML = `<span class="wh-pin-code">${slotCode(rack, sel.ref.level, sel.ref.bay)}</span>`;
      this.pin.position.set(this.selectBox.position.x, this.selectBox.position.y + this.selectBox.scale.y / 2 + 0.25, this.selectBox.position.z);
      this.pin.visible = true;
    } else {
      const g = this.rackGroups.get(sel.id);
      if (!g) return;
      const hb = this.hitboxes.find((h) => h.userData.rackId === sel.id);
      if (hb) this.fitBox(this.selectBox, hb, 0);
      this.selectBox.visible = true;
    }
  }

  /* ── Camera ─────────────────────────────────────────────────────────── */

  private flyTo(pos: THREE.Vector3, target: THREE.Vector3, animate: boolean, ms = 700) {
    this.atHome = false; // home() sets it back after its own flight starts
    if (!animate || this.reduceMotion) {
      this.flight = null;
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this.controls.update();
      return;
    }
    this.flight = {
      from: [this.camera.position.clone(), this.controls.target.clone()],
      to: [pos, target],
      t0: performance.now(),
      ms,
    };
  }

  /** Pixels of the stage covered by floating chrome; the camera centres the view in the rest. */
  private insets = { left: 0, right: 0, top: 0, bottom: 0 };

  setInsets(next: { left: number; right: number; top: number; bottom: number }) {
    const i = this.insets;
    if (i.left === next.left && i.right === next.right && i.top === next.top && i.bottom === next.bottom) return;
    const wasHome = this.atHome;
    this.insets = { ...next };
    this.resize();
    if (wasHome) this.home(true);
  }

  /** The pixels of each side of the stage the floating chrome covers (cards placed on the stage keep clear of them). */
  get covered(): { left: number; right: number; top: number; bottom: number } {
    return { ...this.insets };
  }

  /** Width over height of the part of the stage the floating chrome leaves uncovered (what a framing has to fit). */
  get uncoveredAspect(): number {
    return this.frame().aspect;
  }

  /** The share of the camera's vertical field of view the uncovered part gets (below 1 when a sheet or bar covers the top or bottom). */
  get uncoveredHeightShare(): number {
    return this.frame().frac;
  }

  /** The uncovered part of the stage: its aspect, and the share of the camera's height it gets. */
  private frame() {
    const { clientWidth: w, clientHeight: h } = this.host;
    const { left, right, top, bottom } = this.insets;
    const vw = Math.max(1, w - left - right);
    const vh = Math.max(1, h - top - bottom);
    if (!w || !h) return { aspect: this.camera.aspect || 1.6, frac: 1 };
    return { aspect: vw / vh, frac: vh / (h + Math.abs(top - bottom)) };
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.labels.setSize(w, h);
    // A virtual frame, larger than the canvas by the difference of the opposite insets, whose
    // centre is the centre of the uncovered area; the canvas shows the part of it at the far side.
    const { left, right, top, bottom } = this.insets;
    const fw = w + Math.abs(left - right);
    const fh = h + Math.abs(top - bottom);
    this.camera.aspect = fw / fh;
    if (fw !== w || fh !== h) this.camera.setViewOffset(fw, fh, Math.max(0, right - left), Math.max(0, bottom - top), w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
  }

  /** Time of the last pointer / wheel / key input; an idle map redraws at a third of the frame rate. */
  private lastInput = performance.now();
  private idleFrame = 0;
  private markInput = () => {
    this.lastInput = performance.now();
  };

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    if (
      !this.flight &&
      !this.fling &&
      !this.exts.some((x) => x.busy) &&
      performance.now() - this.lastInput > 3000 &&
      ++this.idleFrame % 3 !== 0
    ) {
      return;
    }
    if (this.flight) {
      const t = Math.min(1, (performance.now() - this.flight.t0) / this.flight.ms);
      const k = easeInOut(t);
      this.camera.position.lerpVectors(this.flight.from[0], this.flight.to[0], k);
      this.controls.target.lerpVectors(this.flight.from[1], this.flight.to[1], k);
      if (t === 1) this.flight = null;
    }
    this.stepFling();
    this.controls.update();
    if (this.exts.length) {
      const now = performance.now();
      for (const e of this.exts) e.frame?.(now);
    }
    this.levelOfDetail();
    this.renderer.render(this.scene, this.camera);
    this.labels.render(this.scene, this.camera);
    this.keepDockTagsInView();
  };

  /** The dock signs, to be kept inside the stage (see `keepDockTagsInView`). */
  private dockTags: CSS2DObject[] = [];
  private readonly tagPoint = new THREE.Vector3();
  /** Each sign's half width and its last shift. A sign's text only changes with a new floor, so its width is measured once. */
  private readonly dockTagFit = new WeakMap<HTMLElement, { half: number; shift: number }>();

  /**
   * A dock sign sits on its door, so a door near the edge of a narrow view would be cut in half. The
   * pill slides sideways (the individual `translate` property, which the renderer's own transform
   * leaves alone) just far enough to stay whole inside the stage.
   *
   * This runs every frame, right after the label renderer has written its transforms, so it must not
   * read layout each time (that forces a synchronous reflow per frame, which a software-rendered GPU
   * cannot afford) nor write a style that has not changed.
   */
  private keepDockTagsInView() {
    const w = this.host.clientWidth;
    if (!w) return;
    const margin = 4;
    for (const tag of this.dockTags) {
      const el = tag.element;
      let fit = this.dockTagFit.get(el);
      if (!fit) {
        const half = el.offsetWidth / 2;
        if (!half) continue; // not laid out yet (hidden or detached): measure on a later frame
        fit = { half, shift: 0 };
        this.dockTagFit.set(el, fit);
      }
      tag.getWorldPosition(this.tagPoint).project(this.camera);
      if (this.tagPoint.z > 1) continue; // behind the camera
      const x = (this.tagPoint.x * 0.5 + 0.5) * w;
      const { half } = fit;
      const clamped = Math.min(Math.max(x, half + margin), Math.max(half + margin, w - half - margin));
      const shift = Math.round(clamped - x);
      if (shift === fit.shift) continue;
      fit.shift = shift;
      el.style.translate = shift ? `${shift}px 0` : '';
    }
  }

  /**
   * Level of detail, as in strategy games: from far away only building and selection labels stay;
   * rack, zone and dock labels come back as the camera closes in. Toggled by a class, only on change.
   */
  private far = false;
  /** Grows with the floor, so the labels of a large warehouse stay up at its whole-floor view. */
  private lodScale = 1;
  /** The distance of the last whole-floor framing of a single building (0 for several): labels stay up out to a bit beyond it. */
  private homeDistance = 0;
  private mid = false;
  private levelOfDetail() {
    const { clientWidth: w, clientHeight: h } = this.host;
    const portrait = w && h ? Math.max(1, Math.sqrt(1.4 / (w / h))) : 1;
    const scale = Math.max(this.lodScale * portrait, this.homeDistance / 52);
    const d = this.camera.position.distanceTo(this.controls.target) / scale;
    // "Mid": too far for every rack code to read on a narrow screen (the stylesheet decides who cares).
    const mid = this.mid ? d > 30 : d > 36;
    if (mid !== this.mid) {
      this.mid = mid;
      this.labels.domElement.classList.toggle('is-mid', mid);
    }
    const far = this.far ? d > 62 : d > 70; // a little hysteresis so labels don't flicker at the edge
    if (far === this.far) return;
    this.far = far;
    this.labels.domElement.classList.toggle('is-far', far);
  }

  /* ── Pointer ────────────────────────────────────────────────────────── */

  private setPointer(e: PointerEvent) {
    this.setPointerXY(e.clientX, e.clientY);
  }

  private setPointerXY(clientX: number, clientY: number) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
  }

  private hitRack(): string | null {
    const hit = this.raycaster.intersectObjects(this.hitboxes, false).find((h) => h.object.parent?.visible !== false && !h.object.parent?.userData.noPick);
    return (hit?.object.userData.rackId as string | undefined) ?? null;
  }

  /** Hidden slots (a level slicer, a ghosted rack) are not pickable. */
  private hitSlot(): SlotMesh | null {
    const hit = this.raycaster.intersectObjects(this.slotMeshes, false).find((h) => h.object.visible && !h.object.userData.noPick);
    return (hit?.object as SlotMesh | undefined) ?? null;
  }

  private pickNow(): Pick {
    const s = this.hitSlot();
    if (s) return { rackId: s.userData.rackId, ref: s.userData.ref };
    return { rackId: this.hitRack(), ref: null };
  }

  private onContext = (e: MouseEvent) => {
    e.preventDefault();
  };

  private floorPoint() {
    return this.raycaster.ray.intersectPlane(this.floorPlane, new THREE.Vector3());
  }

  private onDown = (e: PointerEvent) => {
    if (e.button === 2) {
      this.rightDown = { x: e.clientX, y: e.clientY };
      return;
    }
    if (e.button !== 0) return;
    const touch = e.pointerType === 'touch';
    if (touch) {
      this.touchAt.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touch) {
        this.addTouch(e); // another finger joins the gesture
        return;
      }
      // A second finger during a tool's stroke or a rack drag becomes a pinch when the tool can let
      // go; otherwise the tool keeps its stroke and the extra finger is ignored.
      if (this.claimed || this.drag) {
        this.handOver(e);
        return;
      }
    }
    this.setPointer(e);
    if (this.exts.length) {
      const pick = this.pickNow();
      for (const x of this.exts)
        if (x.pointerDown?.(e, pick)) {
          if (touch) this.claimed = { id: e.pointerId, ext: x };
          this.controls.enabled = false;
          this.renderer.domElement.setPointerCapture(e.pointerId);
          this.down = null;
          // A tool owns this gesture: drop the hover card so it doesn't linger over the drawing.
          this.hoverBox.visible = false;
          this.lastHoverKey = '';
          this.cb.onHover(null);
          return;
        }
    }
    this.down = { x: e.clientX, y: e.clientY, id: e.pointerId };
    if (!this.editing) {
      if (touch) this.startTouch(e);
      return;
    }
    const id = this.hitRack();
    const p = this.floorPoint();
    const g = id ? this.rackGroups.get(id) : undefined;
    // On touch a finger on an unselected rack pans the map, as in any map app; only the selected
    // rack (or a selected group) follows the finger. A tap still selects it.
    const grabbable = !!id && (!touch || this.isSelectedRack(id));
    if (!id || !p || !g || !grabbable) {
      if (touch) this.startTouch(e);
      return;
    }
    this.controls.enabled = false;
    this.renderer.domElement.setPointerCapture(e.pointerId);
    this.drag = { id, offset: g.position.clone().sub(p), start: g.position.clone(), problem: null };
    let group: readonly string[] | undefined;
    for (const x of this.exts) group ??= x.dragGroup?.(id);
    this.dragGroupIds = new Set(group ?? [id]);
    this.cb.onPick({ kind: 'rack', id });
  };

  private onMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') {
      if (this.touchAt.has(e.pointerId)) this.touchAt.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touch?.pts.has(e.pointerId)) {
        this.moveTouch(e);
        return;
      }
    }
    for (const x of this.exts) if (x.pointerMove?.(e)) return;
    if (this.drag) {
      this.setPointer(e);
      const p = this.floorPoint();
      const g = this.rackGroups.get(this.drag.id);
      const r = this.rack(this.drag.id);
      if (!p || !g || !r) return;
      let x = snap(p.x + this.drag.offset.x);
      let z = snap(p.z + this.drag.offset.z);
      for (const ext of this.exts) {
        const adj = ext.dragMove?.(r, x, z);
        if (adj) ({ x, z } = adj);
      }
      if (x === g.position.x && z === g.position.z) return;
      g.position.set(x, 0, z);
      const problem = this.cb.validate(r.id, x, z);
      this.drag.problem = problem;
      const fp = footprint({ ...r, x, z });
      this.dragShadow.visible = true;
      this.dragShadow.position.set((fp.minX + fp.maxX) / 2, 0.01, (fp.minZ + fp.maxZ) / 2);
      this.dragShadow.scale.set(fp.maxX - fp.minX + 0.3, 1, fp.maxZ - fp.minZ + 0.3);
      (this.dragShadow.material as THREE.MeshBasicMaterial).color.set(problem ? C.bad : C.ok);
      this.applySelection();
      this.cb.onDragState({ code: r.code, problem });
      return;
    }
    if (e.buttons) return;
    if (this.hoverPending) return;
    this.hoverPending = true;
    requestAnimationFrame(() => {
      this.hoverPending = false;
      this.hover(e);
    });
  };

  private hover(e: PointerEvent) {
    this.setPointer(e);
    let rackId: string | null = null;
    let ref: SlotRef | null = null;
    if (this.editing) rackId = this.hitRack();
    else {
      const s = this.hitSlot();
      if (s) {
        ref = s.userData.ref;
        rackId = s.userData.rackId;
      } else rackId = this.hitRack();
    }
    let cursor = rackId ? (this.editing ? 'grab' : 'pointer') : '';
    for (const x of this.exts) {
      const c = x.cursor?.(e, { rackId, ref });
      if (c !== undefined) {
        cursor = c;
        break;
      }
    }
    this.renderer.domElement.style.cursor = cursor;
    const key = `${rackId}|${ref ? slotKey(ref) : ''}`;
    if (ref && !this.editing) {
      const m = this.slotMesh(ref)!;
      this.fitBox(this.hoverBox, m, 0.03);
      this.hoverBox.visible = true;
    } else this.hoverBox.visible = false;
    if (!rackId) {
      if (this.lastHoverKey) this.cb.onHover(null);
      this.lastHoverKey = '';
      return;
    }
    this.lastHoverKey = key;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.cb.onHover({ rackId, ref, x: e.clientX - rect.left, y: e.clientY - rect.top });
  }

  private onUp = (e: PointerEvent) => {
    if (e.button === 2) {
      const rd = this.rightDown;
      this.rightDown = null;
      // A right drag pans the camera; only a still right click opens a menu.
      if (rd && Math.hypot(e.clientX - rd.x, e.clientY - rd.y) <= 5) {
        this.setPointer(e);
        const pick = this.pickNow();
        for (const x of this.exts) x.contextMenu?.(e, pick);
      }
      return;
    }
    if (e.pointerType === 'touch') {
      this.touchAt.delete(e.pointerId);
      if (this.touch?.pts.has(e.pointerId)) {
        this.endTouch(e);
        return;
      }
      if (this.claimed?.id === e.pointerId) this.claimed = null;
    }
    for (const x of this.exts)
      if (x.pointerUp?.(e)) {
        this.controls.enabled = true;
        if (this.renderer.domElement.hasPointerCapture(e.pointerId)) this.renderer.domElement.releasePointerCapture(e.pointerId);
        this.down = null;
        return;
      }
    const down = this.down;
    this.down = null;
    if (this.drag) {
      const { id, start, problem } = this.drag;
      const g = this.rackGroups.get(id);
      this.drag = null;
      this.controls.enabled = true;
      this.dragShadow.visible = false;
      this.cb.onDragState(null);
      for (const x of this.exts) x.dragEnd?.();
      if (this.renderer.domElement.hasPointerCapture(e.pointerId)) this.renderer.domElement.releasePointerCapture(e.pointerId);
      if (!g) return;
      const moved = g.position.distanceTo(start) > 0.01;
      if (moved && !problem) this.cb.onDragEnd(id, g.position.x, g.position.z);
      else {
        g.position.copy(start);
        this.applySelection();
      }
      return;
    }
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return; // that was an orbit, not a click
    this.clickAt(e);
  };

  /** A click or a tap: select what is under the pointer (a slot, a rack, or nothing). */
  private clickAt(e: PointerEvent) {
    this.setPointer(e);
    if (this.editing) {
      const id = this.hitRack();
      this.cb.onPick(id ? { kind: 'rack', id } : null);
      return;
    }
    const s = this.hitSlot();
    if (s) {
      this.cb.onPick({ kind: 'slot', ref: s.userData.ref });
      return;
    }
    const id = this.hitRack();
    this.cb.onPick(id ? { kind: 'rack', id } : null);
  }

  /* ── Touch: map gestures ────────────────────────────────────────────── */

  /** Last known position of every finger on the canvas (also those a tool or a drag owns). */
  private touchAt = new Map<number, { x: number; y: number }>();
  /** A finger an extension took (a box selection, a drawing stroke). */
  private claimed: { id: number; ext: SceneExt } | null = null;
  private touch: TouchGesture | null = null;
  private fling: { v: THREE.Vector3; t: number } | null = null;
  private lastTap: { x: number; y: number; t: number } | null = null;

  private isSelectedRack(id: string) {
    const sel = this.selection;
    if (sel?.kind === 'rack' && sel.id === id) return true;
    for (const x of this.exts) {
      const g = x.dragGroup?.(id);
      if (g && g.length > 1) return true;
    }
    return false;
  }

  private startTouch(e: { pointerId: number; clientX: number; clientY: number; timeStamp?: number }) {
    this.flight = null;
    this.fling = null;
    const el = this.renderer.domElement;
    if (!el.hasPointerCapture(e.pointerId)) {
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // a synthetic hand-over pointer may already be gone; the gesture still works without capture
      }
    }
    const p = { x: e.clientX, y: e.clientY };
    const now = performance.now();
    const t: TouchGesture = {
      pts: new Map([[e.pointerId, p]]),
      t0: e.timeStamp ?? now,
      start: p,
      moved: false,
      maxPts: 1,
      mode: null,
      acc: 0,
      longFired: false,
      vel: new THREE.Vector3(),
      lastT: now,
      long: setTimeout(() => {
        if (this.touch !== t || t.moved || t.pts.size !== 1) return;
        this.setPointerXY(p.x, p.y);
        const pick = this.pickNow();
        for (const x of this.exts)
          if (x.longPress?.(pick)) {
            t.longFired = true;
            navigator.vibrate?.(12);
            return;
          }
      }, 480),
    };
    this.touch = t;
    this.atHome = false;
  }

  private addTouch(e: PointerEvent) {
    const t = this.touch!;
    if (t.pts.size >= 2) return; // a third finger changes nothing
    this.renderer.domElement.setPointerCapture(e.pointerId);
    t.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    t.maxPts = Math.max(t.maxPts, t.pts.size);
    t.mode = null;
    t.acc = 0;
    clearTimeout(t.long);
  }

  /** A second finger during a tool's stroke or a rack drag: undo that, and start a two-finger gesture. */
  private handOver(e: PointerEvent) {
    let firstId: number | null = null;
    if (this.claimed) {
      const ext = this.claimed.ext;
      if (!ext.pointerCancel) return false;
      ext.pointerCancel();
      firstId = this.claimed.id;
      this.claimed = null;
    } else if (this.drag) {
      this.cancelDrag();
      firstId = this.down?.id ?? null;
    }
    this.down = null;
    this.controls.enabled = true;
    const first = firstId !== null ? this.touchAt.get(firstId) : undefined;
    if (firstId === null || !first) return false;
    this.startTouch({ pointerId: firstId, clientX: first.x, clientY: first.y });
    this.addTouch(e);
    this.touch!.moved = true; // whatever happens next, it is not a tap
    return true;
  }

  private cancelDrag() {
    if (!this.drag) return;
    const g = this.rackGroups.get(this.drag.id);
    if (g) g.position.copy(this.drag.start);
    this.drag = null;
    this.dragShadow.visible = false;
    this.cb.onDragState(null);
    for (const x of this.exts) x.dragEnd?.();
    this.applySelection();
    this.controls.enabled = true;
  }

  private moveTouch(e: PointerEvent) {
    const t = this.touch!;
    const prev = new Map(t.pts);
    const now = { x: e.clientX, y: e.clientY };
    if (t.pts.size === 1) {
      if (!t.moved) {
        if (Math.hypot(now.x - t.start.x, now.y - t.start.y) < 8) return; // still a tap
        t.moved = true;
        clearTimeout(t.long);
      }
      const a = prev.get(e.pointerId)!;
      t.pts.set(e.pointerId, now);
      const d = this.panBy(a.x, a.y, now.x, now.y);
      const ts = performance.now();
      const dt = Math.max(1, ts - t.lastT);
      if (d) t.vel.lerp(d.divideScalar(dt), 0.5);
      t.lastT = ts;
      return;
    }
    t.pts.set(e.pointerId, now);
    const [ia, ib] = [...t.pts.keys()] as [number, number];
    const a0 = prev.get(ia)!;
    const b0 = prev.get(ib)!;
    const a1 = t.pts.get(ia)!;
    const b1 = t.pts.get(ib)!;
    const step = Math.hypot(a1.x - a0.x, a1.y - a0.y) + Math.hypot(b1.x - b0.x, b1.y - b0.y);
    if (step > 0.5) t.moved = true;
    if (!t.mode) {
      t.acc += step;
      if (t.acc < 14) return;
      // Both fingers sliding the same way up or down, keeping their distance: tilt, as in map apps.
      const parallel =
        this.view === '3d' &&
        Math.sign(a1.y - a0.y) === Math.sign(b1.y - b0.y) &&
        Math.abs(a1.y - a0.y) > 2 * Math.abs(a1.x - a0.x) &&
        Math.abs(b1.y - b0.y) > 2 * Math.abs(b1.x - b0.x) &&
        Math.abs(Math.hypot(b1.x - a1.x, b1.y - a1.y) - Math.hypot(b0.x - a0.x, b0.y - a0.y)) < 4;
      t.mode = parallel ? 'tilt' : 'free';
    }
    if (t.mode === 'tilt') {
      const dy = (a1.y - a0.y + (b1.y - b0.y)) / 2;
      this.tiltBy(-dy * 0.006);
      return;
    }
    // Free: the midpoint pans, the spread zooms around it, the turn rotates around it — all at once.
    const m0 = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 };
    const m1 = { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 };
    this.panBy(m0.x, m0.y, m1.x, m1.y);
    const pivot = this.floorAt(m1.x, m1.y);
    if (!pivot) return;
    const d0 = Math.hypot(b0.x - a0.x, b0.y - a0.y);
    const d1 = Math.hypot(b1.x - a1.x, b1.y - a1.y);
    if (d0 > 0 && d1 > 0) {
      const k = this.clampZoom(d0 / d1);
      this.camera.position.sub(pivot).multiplyScalar(k).add(pivot);
      this.controls.target.sub(pivot).multiplyScalar(k).add(pivot);
    }
    if (this.view === '3d') {
      let da = Math.atan2(b1.y - a1.y, b1.x - a1.x) - Math.atan2(b0.y - a0.y, b0.x - a0.x);
      if (da > Math.PI) da -= 2 * Math.PI;
      if (da < -Math.PI) da += 2 * Math.PI;
      // Fingers turning clockwise turn the floor clockwise under them: the camera turns the other way.
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), da);
      this.camera.position.sub(pivot).applyQuaternion(q).add(pivot);
      this.controls.target.sub(pivot).applyQuaternion(q).add(pivot);
    }
  }

  private endTouch(e: PointerEvent) {
    const t = this.touch!;
    const at = t.pts.get(e.pointerId)!;
    t.pts.delete(e.pointerId);
    if (this.renderer.domElement.hasPointerCapture(e.pointerId)) this.renderer.domElement.releasePointerCapture(e.pointerId);
    if (t.pts.size > 0) {
      // One finger stays: it keeps panning from where it is.
      t.mode = null;
      t.acc = 0;
      t.vel.set(0, 0, 0);
      t.lastT = performance.now();
      return;
    }
    clearTimeout(t.long);
    this.touch = null;
    this.down = null;
    if (t.longFired) return;
    const now = performance.now();
    // How long the finger was down, by the events' own clock: a page busy drawing handles them late,
    // and its delay must not turn a quick tap into a slow one.
    const quick = e.timeStamp - t.t0 < 400;
    if (!t.moved && quick && t.maxPts >= 2) {
      this.zoomAt(at.x, at.y, 1.6); // two-finger tap: zoom out
      return;
    }
    if (!t.moved && quick) {
      const last = this.lastTap;
      if (last && e.timeStamp - last.t < 320 && Math.hypot(at.x - last.x, at.y - last.y) < 32) {
        this.lastTap = null;
        this.zoomAt(at.x, at.y, 0.5); // double tap: zoom in where tapped
        return;
      }
      this.lastTap = { x: at.x, y: at.y, t: e.timeStamp };
      this.clickAt(e);
      return;
    }
    // A swipe keeps gliding for a moment and slows down, like any map.
    if (t.maxPts === 1 && now - t.lastT < 80 && t.vel.length() > 0.004) this.fling = { v: t.vel.clone(), t: now };
  }

  private onCancel = (e: PointerEvent) => {
    this.touchAt.delete(e.pointerId);
    if (this.touch?.pts.has(e.pointerId)) {
      this.touch.pts.delete(e.pointerId);
      if (!this.touch.pts.size) {
        clearTimeout(this.touch.long);
        this.touch = null;
      }
      return;
    }
    if (this.claimed?.id === e.pointerId) {
      this.claimed.ext.pointerCancel?.();
      this.claimed = null;
      this.controls.enabled = true;
    }
    if (this.drag && this.down?.id === e.pointerId) this.cancelDrag();
    this.down = null;
  };

  /** Moves the camera so the floor point under (ax, ay) ends up under (bx, by). Returns the shift. */
  private panBy(ax: number, ay: number, bx: number, by: number) {
    const pa = this.floorAt(ax, ay);
    const pb = this.floorAt(bx, by);
    if (!pa || !pb) return null;
    const d = this.keepNear(pa.sub(pb));
    this.camera.position.add(d);
    this.controls.target.add(d);
    return d.clone();
  }

  /** Limits a camera shift so the point looked at never leaves the building's surroundings. */
  private keepNear(d: THREE.Vector3) {
    d.y = 0;
    const l = this.layout;
    if (!l) return d;
    const m = 8;
    const t = this.controls.target;
    d.x = THREE.MathUtils.clamp(t.x + d.x, -m, l.width + m) - t.x;
    d.z = THREE.MathUtils.clamp(t.z + d.z, -m, l.depth + m) - t.z;
    return d;
  }

  /** Tilts the camera around the point it looks at (radians; positive leans towards the horizon). */
  private tiltBy(rad: number) {
    const off = this.camera.position.clone().sub(this.controls.target);
    const sph = new THREE.Spherical().setFromVector3(off);
    sph.phi = THREE.MathUtils.clamp(sph.phi + rad, 0.12, this.controls.maxPolarAngle);
    this.camera.position.copy(this.controls.target).add(off.setFromSpherical(sph));
  }

  /** A zoom factor limited so the camera stays within the zoom range. */
  private clampZoom(k: number) {
    const dist = this.camera.position.distanceTo(this.controls.target);
    const next = THREE.MathUtils.clamp(dist * k, this.controls.minDistance, this.controls.maxDistance);
    return next / dist;
  }

  private stepFling() {
    const f = this.fling;
    if (!f) return;
    if (this.touch || this.flight) {
      this.fling = null;
      return;
    }
    const now = performance.now();
    const dt = Math.min(48, now - f.t);
    f.t = now;
    const d = this.keepNear(f.v.clone().multiplyScalar(dt));
    this.camera.position.add(d);
    this.controls.target.add(d);
    f.v.multiplyScalar(Math.pow(0.93, dt / 16));
    if (f.v.length() < 0.0005) this.fling = null;
  }

  private onLeave = () => {
    this.hoverBox.visible = false;
    this.lastHoverKey = '';
    this.cb.onHover(null);
  };
}
