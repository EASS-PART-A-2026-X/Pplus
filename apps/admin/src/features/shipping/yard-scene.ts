/*
 * The loading yard in 3D: the tenant's own warehouse (its floor plan from the map: size, zones,
 * racks and the docks on the front wall) with the shipment's trucks backed onto the docks, each
 * carrying its pallets. three.js only — no React; `load-planner.tsx` drives it.
 *
 * World axes follow the warehouse map: x along the building's width, z along its depth, y up.
 * The front wall is z = depth; docks sit on it at their x. A truck is modelled along its own x
 * (cab at -x, doors at +x) and turned so its doors face the wall; its open curtain side faces +x,
 * where the camera stands.
 *
 * It renders only when something changed (camera, animation, data) so an idle yard costs nothing.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { Layout } from '@/features/warehouse/model';
import { BAY_W, LEVEL_H, RACK_D, rackSize } from '@/features/warehouse/model';
import { BX0, PALLET_H, TruckModel, canvasTex, disposeTruckKit, reduceMotion, rnd, truckKit, FONT, type TruckPallet, type TruckSpec } from './truck-model';

export type YardPallet = TruckPallet;
export type YardTruck = TruckSpec;

export type YardView = 'truck' | 'inside' | 'top' | 'yard';
export type YardTheme = 'light' | 'dark';
export interface YardHit {
  truck: number;
  itemId: string | null;
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/* ── palette per theme ─────────────────────────────────────────────────── */

const THEME = {
  light: { sky: 0xd6dedb, yard: '#a9b1ae', yardGrain: 'rgba(0,0,0,.05)', paint: '#e3b43c', slab: 0xe7ece9, wall: 0xc9d1ce, wallTop: 0x0f6e56, hemi: 0.55, sun: 2.6, env: 0.75, lamp: 1.2 },
  dark: { sky: 0x10161a, yard: '#1f272c', yardGrain: 'rgba(255,255,255,.035)', paint: '#b98d2c', slab: 0x2a343b, wall: 0x36424a, wallTop: 0x0f6e56, hemi: 0.28, sun: 1.4, env: 0.42, lamp: 2.4 },
} as const;

/* ── the scene ─────────────────────────────────────────────────────────── */

export class YardScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(32, 1, 0.1, 400);
  private controls: OrbitControls;
  private kit = truckKit('light');
  private M = this.kit.M;
  private hemi = new THREE.HemisphereLight(0xffffff, 0x9aa7a2, 0.55);
  private sun = new THREE.DirectionalLight(0xfff8ec, 2.6);
  private world = new THREE.Group();
  private building = new THREE.Group();
  private trucks: TruckModel[] = [];
  private docks: { x: number; label: string }[] = [];
  private layout: Layout | null = null;
  private themeName: YardTheme = 'light';
  private active = 0;
  private view: YardView = 'truck';
  private camAnim: null | { from: THREE.Vector3; to: THREE.Vector3; tf: THREE.Vector3; tt: THREE.Vector3; t0: number; dur: number } = null;
  private dirty = true;
  private raf = 0;
  private ro: ResizeObserver;
  private highlightId: string | null = null;
  private onDrive: (() => void) | null = null;
  /** Called after each rendered frame (labels, popovers follow the camera). */
  onFrame: (() => void) | null = null;
  /** Called when the user starts orbiting (the view buttons let go of their state). */
  onUserMove: (() => void) | null = null;

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.touchAction = 'none';
    host.prepend(this.renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.scene.background = new THREE.Color(THEME.light.sky);
    this.scene.fog = new THREE.Fog(THEME.light.sky, 60, 140);
    this.scene.add(this.world);
    this.world.add(this.building);
    this.scene.add(this.hemi);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0003;
    this.sun.shadow.normalBias = 0.025;
    this.sun.shadow.radius = 4;
    this.scene.add(this.sun, this.sun.target);
    const fill = new THREE.DirectionalLight(0xdfe9ff, 0.45);
    fill.position.set(-20, 10, -10);
    this.scene.add(fill);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.rotateSpeed = 0.6;
    this.controls.zoomSpeed = 0.9;
    this.controls.panSpeed = 0.7;
    this.controls.screenSpacePanning = false;
    this.controls.minDistance = 4;
    this.controls.maxDistance = 120;
    this.controls.minPolarAngle = 0.12;
    this.controls.maxPolarAngle = 1.42;
    this.controls.zoomToCursor = true;
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this.controls.addEventListener('change', () => (this.dirty = true));
    this.controls.addEventListener('start', () => {
      this.camAnim = null;
      this.onUserMove?.();
    });

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
    this.raf = requestAnimationFrame((t) => this.loop(t));
  }

  /* ── building from the warehouse plan ── */

  setLayout(layout: Layout) {
    this.layout = layout;
    this.building.clear();
    const T = THEME[this.themeName];
    const W = layout.width;
    const D = layout.depth;
    const docks = [...layout.docks].sort((a, b) => a.x - b.x);
    this.docks = (docks.length ? docks : [{ id: 'd', label: 'רמפה', x: W / 2 }]).map((d) => ({ x: d.x, label: d.label }));

    // Yard: asphalt with a bay painted in front of every dock, plus a staging lane.
    const GW = Math.max(W + 40, 80);
    const GD = D + 70;
    const gx0 = W / 2 - GW / 2;
    const gz0 = -20;
    const yard = canvasTex(2048, Math.round((2048 * GD) / GW), (g, w, h) => {
      const u = w / GW;
      const X = (x: number) => (x - gx0) * u;
      const Z = (z: number) => (z - gz0) * u;
      g.fillStyle = T.yard;
      g.fillRect(0, 0, w, h);
      const r = rnd(5);
      for (let i = 0; i < 50000; i++) {
        g.fillStyle = T.yardGrain;
        g.fillRect(r() * w, r() * h, 2, 2);
      }
      g.fillStyle = T.paint;
      for (const d of this.docks) {
        g.fillRect(X(d.x - 1.75), Z(D + 0.4), 0.12 * u, 13 * u);
        g.fillRect(X(d.x + 1.63), Z(D + 0.4), 0.12 * u, 13 * u);
      }
      g.fillRect(X(gx0 + 4), Z(D + 15.5), (GW - 8) * u, 0.15 * u);
      g.save();
      g.fillStyle = this.themeName === 'dark' ? 'rgba(255,255,255,.5)' : 'rgba(255,255,255,.85)';
      g.font = `700 ${1.0 * u}px ${FONT}`;
      g.textAlign = 'center';
      this.docks.forEach((d, i) => g.fillText(String(i + 1), X(d.x), Z(D + 12.6)));
      g.restore();
    });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(GW, GD), new THREE.MeshStandardMaterial({ map: yard, roughness: 0.95 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(gx0 + GW / 2, 0, gz0 + GD / 2);
    ground.receiveShadow = true;
    this.building.add(ground);

    // Floor slab and zone tints.
    const slab = new THREE.Mesh(new THREE.BoxGeometry(W, 0.2, D), new THREE.MeshStandardMaterial({ color: T.slab, roughness: 0.9 }));
    slab.position.set(W / 2, 0.1, D / 2);
    slab.receiveShadow = true;
    this.building.add(slab);
    for (const z of layout.zones) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(z.w, z.d), new THREE.MeshBasicMaterial({ color: z.color, transparent: true, opacity: 0.1, depthWrite: false }));
      m.rotation.x = -Math.PI / 2;
      m.position.set(z.x + z.w / 2, 0.205, z.z + z.d / 2);
      this.building.add(m);
    }

    // Walls: back and sides full height; the front wall has a door at every dock.
    const WH = 6.5;
    const t = 0.3;
    const wallMat = new THREE.MeshStandardMaterial({
      roughness: 0.8,
      map: canvasTex(1024, 256, (g, w, h) => {
        g.fillStyle = `#${T.wall.toString(16).padStart(6, '0')}`;
        g.fillRect(0, 0, w, h);
        for (let x = 0; x < w; x += 8) {
          g.fillStyle = this.themeName === 'dark' ? 'rgba(0,0,0,.16)' : 'rgba(0,0,0,.08)';
          g.fillRect(x, 0, 3, h);
        }
      }),
    });
    const band = new THREE.MeshStandardMaterial({ color: T.wallTop, roughness: 0.5 });
    const wall = (w: number, x: number, z: number, along: 'x' | 'z', h = WH) => {
      const geo = along === 'x' ? new THREE.BoxGeometry(w, h, t) : new THREE.BoxGeometry(t, h, w);
      const m = new THREE.Mesh(geo, wallMat);
      m.position.set(x, h / 2 + 0.2, z);
      m.castShadow = true;
      m.receiveShadow = true;
      this.building.add(m);
      const b = new THREE.Mesh(along === 'x' ? new THREE.BoxGeometry(w + 0.02, 0.6, t + 0.04) : new THREE.BoxGeometry(t + 0.04, 0.6, w + 0.02), band);
      b.position.set(x, h + 0.2 - 0.3, z);
      this.building.add(b);
    };
    wall(W + t * 2, W / 2, -t / 2, 'x');
    wall(D, -t / 2, D / 2, 'z');
    wall(D, W + t / 2, D / 2, 'z');
    const doorW = 3.2;
    const doorH = 4;
    let from = -t;
    for (const d of this.docks) {
      const a = d.x - doorW / 2;
      if (a > from) wall(a - from, (from + a) / 2, D + t / 2, 'x');
      // lintel over the door
      const lintel = new THREE.Mesh(new THREE.BoxGeometry(doorW, WH - doorH, t), wallMat);
      lintel.position.set(d.x, doorH + 0.2 + (WH - doorH) / 2, D + t / 2);
      lintel.castShadow = true;
      this.building.add(lintel);
      const lb = new THREE.Mesh(new THREE.BoxGeometry(doorW + 0.02, 0.6, t + 0.04), band);
      lb.position.set(d.x, WH + 0.2 - 0.3, D + t / 2);
      this.building.add(lb);
      this.dockDressing(d, D, doorW, doorH);
      from = d.x + doorW / 2;
    }
    if (W + t > from) wall(W + t - from, (from + W + t) / 2, D + t / 2, 'x');

    // Racks: blue uprights, orange beams, a pallet on every planned slot.
    const assigned = new Set(Object.keys(layout.assign));
    const loadBox = new THREE.BoxGeometry(1.15, 1.05, 0.95);
    const kraftMat = new THREE.MeshStandardMaterial({ color: 0xc79d66, roughness: 0.9 });
    const upright = new THREE.BoxGeometry(0.08, 1, 0.08);
    const beam = new THREE.BoxGeometry(1, 0.1, 0.06);
    for (const r of layout.racks) {
      const g = new THREE.Group();
      g.position.set(r.x, 0.2, r.z);
      if (r.rot === 90) g.rotation.y = Math.PI / 2;
      const len = rackSize({ bays: r.bays, rot: 0 }).w;
      const levels = r.kind === 'floor' ? 0 : r.levels;
      const height = Math.max(1, levels) * LEVEL_H;
      if (r.kind === 'rack') {
        for (let b = 0; b <= r.bays; b++)
          for (const z of [-RACK_D / 2, RACK_D / 2]) {
            const u = new THREE.Mesh(upright, this.M.upright);
            u.scale.y = height;
            u.position.set(-len / 2 + b * BAY_W, height / 2, z);
            u.castShadow = true;
            g.add(u);
          }
        for (let l = 1; l < levels; l++)
          for (const z of [-RACK_D / 2, RACK_D / 2]) {
            const bm = new THREE.Mesh(beam, this.M.beam);
            bm.scale.x = len;
            bm.position.set(0, l * LEVEL_H, z);
            g.add(bm);
          }
      }
      for (let level = 1; level <= Math.max(1, r.levels); level++)
        for (let bay = 1; bay <= r.bays; bay++) {
          if (!assigned.has(`${r.id}/${level}/${bay}`)) continue;
          const y = r.kind === 'floor' ? 0 : (level - 1) * LEVEL_H;
          const p = new THREE.Mesh(this.kit.palletGeo, this.M.wood);
          p.position.set(-len / 2 + (bay - 0.5) * BAY_W, y + (level > 1 ? 0.05 : 0), 0);
          p.castShadow = true;
          g.add(p);
          const c = new THREE.Mesh(loadBox, kraftMat);
          c.position.set(p.position.x, p.position.y + PALLET_H + 0.525, 0);
          c.castShadow = true;
          c.receiveShadow = true;
          g.add(c);
        }
      this.building.add(g);
    }
    this.fitShadow();
    this.placeTrucks();
    this.dirty = true;
  }

  /** Door frame, raised roller door, leveller, bumpers, lamp and the dock's sign. */
  private dockDressing(d: { x: number; label: string }, D: number, doorW: number, doorH: number) {
    const M = this.M;
    const g = new THREE.Group();
    g.position.set(d.x, 0.2, D);
    const box = (w: number, h: number, dd: number, m: THREE.Material, x: number, y: number, z: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, dd), m);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      g.add(mesh);
      return mesh;
    };
    box(doorW, doorH, 0.05, M.dark, 0, doorH / 2, 0.05); // the dark inside of the opening
    box(doorW + 0.1, 0.45, 0.4, M.door, 0, doorH - 0.15, 0.4); // rolled-up door
    for (const s of [-1, 1]) {
      box(0.12, doorH, 0.12, M.yellow, s * (doorW / 2 + 0.02), doorH / 2, 0.36);
      box(0.25, 0.4, 0.22, M.rubberPad, s * 1.2, 1.15, 0.45);
    }
    box(2.2, 0.06, 0.5, M.steel, 0, 1.03, 0.55); // dock leveller lip
    const lamp = box(0.4, 0.12, 0.3, M.lamp, -doorW / 2 - 0.4, doorH + 0.4, 0.3);
    lamp.castShadow = false;
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(2.2, 0.55),
      new THREE.MeshStandardMaterial({
        transparent: true,
        map: canvasTex(512, 128, (c, w, h) => {
          c.fillStyle = '#16202a';
          c.beginPath();
          c.roundRect(4, 4, w - 8, h - 8, 18);
          c.fill();
          c.fillStyle = '#fff';
          c.font = `700 64px ${FONT}`;
          c.textAlign = 'center';
          c.direction = 'rtl';
          c.fillText(d.label, w / 2, h / 2 + 22);
        }),
      }),
    );
    sign.position.set(0, doorH + 0.75, 0.33);
    g.add(sign);
    this.building.add(g);
  }

  private fitShadow() {
    const l = this.layout;
    if (!l) return;
    const cx = l.width / 2;
    const cz = l.depth + 6;
    const span = Math.max(l.width, l.depth) / 2 + 22;
    this.sun.position.set(cx - 18, 28, cz + 22);
    this.sun.target.position.set(cx, 0, cz);
    Object.assign(this.sun.shadow.camera, { left: -span, right: span, top: span, bottom: -span, near: 1, far: 120 });
    this.sun.shadow.camera.updateProjectionMatrix();
  }

  /* ── trucks ── */

  /** Truck i parks backed onto dock i; trucks beyond the docks wait in the staging lane. */
  private parking(i: number): THREE.Vector3 {
    const D = this.layout?.depth ?? 20;
    const dock = this.docks[i];
    if (dock) return new THREE.Vector3(dock.x, 0, D + 0.55);
    const W = this.layout?.width ?? 30;
    const extra = i - this.docks.length;
    return new THREE.Vector3(W / 2 + (extra - 0.5) * 4.2, 0, D + 18);
  }

  setTrucks(list: YardTruck[]) {
    list.forEach((spec, i) => {
      const t = this.trucks[i];
      if (t) {
        t.update(spec);
        return;
      }
      const made = new TruckModel(spec, this.kit);
      made.root.rotation.y = Math.PI / 2;
      this.trucks[i] = made;
      this.world.add(made.root);
    });
    while (this.trucks.length > list.length) this.trucks.pop()?.dispose();
    this.placeTrucks();
    this.highlight(this.highlightId);
    this.dirty = true;
  }

  private placeTrucks() {
    this.trucks.forEach((t, i) => {
      const p = this.parking(i);
      // Rear of the box (local x = bx1) touches the dock: root.z - bx1 = p.z.
      t.home.set(p.x, 0, p.z + t.bx1);
      if (!t.driving) t.root.position.copy(t.home);
    });
  }

  /** A see-through pallet where the next one would go on truck `i` (null hides it). */
  showGhost(i: number | null, nextSpot?: number | null) {
    this.trucks.forEach((t) => t.setGhost(null, 'ok'));
    if (i == null || nextSpot == null) {
      this.dirty = true;
      return;
    }
    const t = this.trucks[i];
    if (!t) return;
    t.setGhost(nextSpot, 'ok');
    this.dirty = true;
  }

  highlight(itemId: string | null) {
    this.highlightId = itemId;
    this.trucks.forEach((t, i) => t.setHighlight(i === this.active ? itemId : null));
    this.dirty = true;
  }

  /* ── camera ── */

  setActive(i: number, fly = true) {
    this.active = i;
    if (this.view === 'yard') this.view = 'truck';
    this.highlight(this.highlightId);
    if (fly) this.fly();
  }

  setView(v: YardView) {
    this.view = v;
    this.fly();
  }

  getView() {
    return this.view;
  }

  private fitDist(r: number) {
    const a = this.camera.aspect;
    const v = THREE.MathUtils.degToRad(this.camera.fov) / 2;
    const h = Math.atan(Math.tan(v) * a);
    return (r / Math.sin(Math.min(v, h))) * 1.02;
  }

  private goal(): { pos: THREE.Vector3; tg: THREE.Vector3 } | null {
    if (this.view === 'yard' || !this.trucks.length) {
      const l = this.layout;
      const W = l?.width ?? 30;
      const D = l?.depth ?? 20;
      const tg = new THREE.Vector3(W / 2, 2, D * 0.65 + 4);
      const r = Math.max(W, D + 16) / 2 + 2;
      return { pos: new THREE.Vector3(0.35, 0.75, 1).normalize().multiplyScalar(this.fitDist(r)).add(tg), tg };
    }
    const t = this.trucks[Math.min(this.active, this.trucks.length - 1)]!;
    // Truck-local centre of the whole truck / of the cargo box, in world coordinates.
    const center = (localX: number, y: number) => t.root.localToWorld(new THREE.Vector3(localX, y, 0)).setY(y);
    const len = t.bx1 + 3.85;
    if (this.view === 'top') {
      const tg = center((t.bx1 - 3.85) / 2, 1.4);
      return { pos: new THREE.Vector3(0.24, 1, 0.04).normalize().multiplyScalar(this.fitDist(len / 2 + 0.6)).add(tg), tg };
    }
    if (this.view === 'inside') {
      const tg = center((BX0 + t.bx1) / 2, 1.8);
      return { pos: new THREE.Vector3(1, 0.42, 0.18).normalize().multiplyScalar(this.fitDist((t.bx1 - BX0) / 2 + 0.3)).add(tg), tg };
    }
    const tg = center((t.bx1 - 3.85) / 2, 1.7);
    return { pos: new THREE.Vector3(1, 0.4, 0.42).normalize().multiplyScalar(this.fitDist(len / 2 + 1.4)).add(tg), tg };
  }

  fly(instant = false) {
    const G = this.goal();
    if (!G) return;
    if (instant || reduceMotion()) {
      this.camera.position.copy(G.pos);
      this.controls.target.copy(G.tg);
      this.camAnim = null;
    } else {
      this.camAnim = { from: this.camera.position.clone(), to: G.pos, tf: this.controls.target.clone(), tt: G.tg, t0: performance.now(), dur: 950 };
    }
    this.dirty = true;
  }

  /* ── picking & projection ── */

  private ray = new THREE.Raycaster();
  private ndc = new THREE.Vector2();
  pick(clientX: number, clientY: number): YardHit | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.camera);
    // Pallet groups first (each belongs to one truck), then the box around a whole truck.
    const owner = new Map<THREE.Object3D, number>();
    this.trucks.forEach((t, i) => t.pickables().forEach((c) => owner.set(c, i)));
    const hit = this.ray.intersectObjects([...owner.keys()], true)[0];
    if (hit) {
      let o: THREE.Object3D | null = hit.object;
      while (o && !owner.has(o)) o = o.parent;
      return { truck: o ? (owner.get(o) ?? -1) : -1, itemId: (hit.object.userData.itemId as string | undefined) ?? null };
    }
    const th = this.ray.intersectObjects(
      this.trucks.map((t) => t.hit),
      false,
    )[0];
    return th ? { truck: this.trucks.findIndex((t) => t.hit === th.object), itemId: null } : null;
  }

  private v = new THREE.Vector3();
  private project(p: THREE.Vector3) {
    this.v.copy(p).project(this.camera);
    const r = this.host.getBoundingClientRect();
    return { x: ((this.v.x + 1) / 2) * r.width, y: ((1 - this.v.y) / 2) * r.height, visible: this.v.z < 1 };
  }

  /** Screen position (stage pixels) above truck i, for its label. */
  labelPos(i: number) {
    const t = this.trucks[i];
    if (!t || !t.root.visible) return null;
    return this.project(t.root.localToWorld(new THREE.Vector3((t.bx1 - 3.85) / 2, t.top + 0.9, 0)));
  }

  /** Screen position above the pallets of one item on truck i (for its popover). */
  itemPos(i: number, itemId: string) {
    const top = this.trucks[i]?.itemTop(itemId);
    return top ? this.project(top) : null;
  }

  /* ── drive off after posting, and back in for the next shipment ── */

  driveOff(onDone: () => void) {
    if (reduceMotion() || !this.trucks.length) {
      onDone();
      return;
    }
    this.onDrive = onDone;
    this.trucks.forEach((t, i) => t.driveOff(() => this.driveStepped(), i * 650));
    this.view = 'yard';
    this.fly();
  }

  /** Reports to `driveOff`'s caller once every truck has finished what it was doing. */
  private driveStepped() {
    if (!this.onDrive || !this.trucks.every((t) => !t.driving)) return;
    const cb = this.onDrive;
    this.onDrive = null;
    cb();
  }

  arrive() {
    this.trucks.forEach((t, i) => t.arrive(i * 300));
    this.dirty = true;
  }

  /* ── theme, size, loop ── */

  setTheme(t: YardTheme) {
    if (t === this.themeName) return;
    this.themeName = t;
    const T = THEME[t];
    (this.scene.background as THREE.Color).set(T.sky);
    this.scene.fog?.color.set(T.sky);
    this.hemi.intensity = T.hemi;
    this.sun.intensity = T.sun;
    this.scene.environmentIntensity = T.env;
    this.M.lamp.emissiveIntensity = T.lamp;
    if (this.layout) this.setLayout(this.layout);
    this.dirty = true;
  }

  private resize() {
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (!this.camAnim) this.fly(true);
    this.dirty = true;
  }

  private loop(now: number) {
    this.raf = requestAnimationFrame((t) => this.loop(t));
    let moving = false;
    if (this.camAnim) {
      const a = this.camAnim;
      const t = Math.min(1, (now - a.t0) / a.dur);
      const e = easeInOut(t);
      this.camera.position.lerpVectors(a.from, a.to, e);
      this.controls.target.lerpVectors(a.tf, a.tt, e);
      if (t >= 1) this.camAnim = null;
      moving = true;
    }
    for (const t of this.trucks) {
      t.setRoofVisible(this.view !== 'top' && this.view !== 'inside');
      if (t.tick(now)) moving = true;
    }
    const changed = this.controls.update();
    if (moving || changed || this.dirty) {
      this.renderer.render(this.scene, this.camera);
      this.dirty = false;
      this.onFrame?.();
    }
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.controls.dispose();
    this.onDrive = null;
    this.trucks.forEach((t) => t.dispose());
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        const m = o.material as THREE.Material | THREE.Material[];
        (Array.isArray(m) ? m : [m]).forEach((x) => x.dispose());
      }
    });
    disposeTruckKit(this.kit);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
