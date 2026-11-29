/*
 * One 3D truck (cab, cargo box, curtain side, pallets), shared by the shipment yard and the
 * warehouse map. three.js only — no React. The caller owns the scene, the camera and the render
 * loop: it adds `model.root` to its scene, calls `tick(now)` every frame (a `true` answer means
 * "still animating, keep rendering") and redraws after calling any setter.
 *
 * The truck is modelled along its own x (cab at -x, doors at +x); the caller turns and parks `root`.
 * `TruckKit` holds what trucks have in common (materials, textures, tyre and pallet geometry); build
 * it once per scene with `truckKit` and free it once with `disposeTruckKit`.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PALLET_LONG, PALLET_SHORT, palletGrid, type VehicleKind } from './load';

export interface TruckPallet {
  itemId: string;
  /** `#rrggbb` of the product (its bag colour), or null for clear / unknown. */
  color: string | null;
  /** Short text printed on the carton labels, e.g. "75×90". */
  label: string;
  fill: number;
  spot: number | null;
}

export interface TruckSpec {
  id: string;
  name: string;
  plate: string;
  kind: VehicleKind;
  length: number;
  width: number;
  height: number;
  /** 0 (empty) … 1 (at payload) … >1 (over): drives the suspension sag. */
  loadRatio: number;
  pallets: TruckPallet[];
}

const reduceMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const ease = (t: number) => 1 - Math.pow(1 - t, 3);
const easeIn = (t: number) => t * t * t;

function rnd(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = Math.imul(s ^ (s >>> 15), 2246822507) ^ Math.imul(s ^ (s >>> 13), 3266489909)) >>> 0) / 4294967296;
}
function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D, w: number, h: number) => void) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  if (g) draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
const FONT = '"IBM Plex Sans Hebrew", system-ui, sans-serif';

/* ── shared materials ──────────────────────────────────────────────────── */

function materials() {
  return {
    paint: new THREE.MeshPhysicalMaterial({ color: 0xf3f5f4, roughness: 0.3, clearcoat: 0.9, clearcoatRoughness: 0.12 }),
    green: new THREE.MeshPhysicalMaterial({ color: 0x0f6e56, roughness: 0.32, clearcoat: 0.7 }),
    plastic: new THREE.MeshStandardMaterial({ color: 0x2a3035, roughness: 0.72 }),
    steel: new THREE.MeshStandardMaterial({ color: 0x3a4146, roughness: 0.5, metalness: 0.6 }),
    chrome: new THREE.MeshStandardMaterial({ color: 0xdfe3e6, roughness: 0.18, metalness: 1 }),
    rubber: new THREE.MeshStandardMaterial({ color: 0x161819, roughness: 0.95 }),
    glass: new THREE.MeshPhysicalMaterial({ color: 0x101a22, roughness: 0.03, metalness: 0.2, clearcoat: 1, envMapIntensity: 1.8 }),
    lamp: new THREE.MeshStandardMaterial({ color: 0xfff6dc, emissive: 0xfff0c8, emissiveIntensity: 0.8, roughness: 0.15 }),
    amber: new THREE.MeshStandardMaterial({ color: 0xffa53a, emissive: 0xb86a10, emissiveIntensity: 0.5 }),
    tail: new THREE.MeshStandardMaterial({ color: 0xb3261e, emissive: 0x8a1510, emissiveIntensity: 0.6, roughness: 0.3 }),
    wood: new THREE.MeshStandardMaterial({ color: 0xc19a6b, roughness: 0.85 }),
    woodDark: new THREE.MeshStandardMaterial({ color: 0x9c7a50, roughness: 0.9 }),
    upright: new THREE.MeshStandardMaterial({ color: 0x1f5fa8, roughness: 0.5, metalness: 0.3 }),
    beam: new THREE.MeshStandardMaterial({ color: 0xe8772e, roughness: 0.5, metalness: 0.2 }),
    yellow: new THREE.MeshStandardMaterial({ color: 0xe3b43c, roughness: 0.6 }),
    rubberPad: new THREE.MeshStandardMaterial({ color: 0x1d1f21, roughness: 0.85 }),
    door: new THREE.MeshStandardMaterial({ color: 0xcfd6d3, roughness: 0.6, metalness: 0.3 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x0b1014, roughness: 1 }),
    film: new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.12, transmission: 0, transparent: true, opacity: 0.18, clearcoat: 1, clearcoatRoughness: 0.05, depthWrite: false }),
    hit: new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false }),
  };
}
export type TruckMaterials = ReturnType<typeof materials>;

/* ── carton faces for a pallet load ────────────────────────────────────── */

function kraft(g: CanvasRenderingContext2D, w: number, h: number, seed: number) {
  const r = rnd(seed);
  g.fillStyle = '#c79d66';
  g.fillRect(0, 0, w, h);
  for (let i = 0; i < w; i += 6) {
    g.fillStyle = `rgba(90,60,20,${0.025 + 0.02 * Math.sin(i * 0.7)})`;
    g.fillRect(i, 0, 3, h);
  }
  for (let i = 0; i < 700; i++) {
    g.fillStyle = r() < 0.5 ? 'rgba(80,50,15,.07)' : 'rgba(255,240,210,.08)';
    g.fillRect(r() * w, r() * h, r() * 30 + 4, 1);
  }
}

/** One face of a full pallet: a grid of cartons, each with a printed label in the product colour. */
function loadFace(label: string, color: string | null, cols: number, rows: number, seed: number) {
  const W = 512;
  const H = 512;
  return canvasTex(W, H, (g) => {
    kraft(g, W, H, seed);
    const cw = W / cols;
    const ch = H / rows;
    for (let c = 0; c < cols; c++)
      for (let r = 0; r < rows; r++) {
        const x = c * cw;
        const y = r * ch;
        g.fillStyle = 'rgba(60,35,10,.35)';
        g.fillRect(x, y, cw, 2);
        g.fillRect(x, y, 2, ch);
        g.fillStyle = 'rgba(220,190,140,.65)';
        g.fillRect(x, y + 3, cw, 6);
        const lw = cw * 0.58;
        const lh = ch * 0.42;
        const lx = x + cw - lw - cw * 0.1;
        const ly = y + ch * 0.3;
        g.fillStyle = 'rgba(250,248,242,.95)';
        g.fillRect(lx, ly, lw, lh);
        g.fillStyle = color ?? '#7fa3b3';
        g.fillRect(lx, ly, lw, lh * 0.24);
        g.fillStyle = '#1b232a';
        g.font = `700 ${Math.round(lh * 0.36)}px ${FONT}`;
        g.textAlign = 'center';
        g.direction = 'ltr';
        g.fillText(label, lx + lw / 2, ly + lh * 0.78);
        g.strokeStyle = 'rgba(55,35,15,.6)';
        g.lineWidth = 2;
        const ax = x + cw * 0.16;
        const ay = y + ch * 0.36;
        g.beginPath();
        g.moveTo(ax, ay + ch * 0.3);
        g.lineTo(ax, ay);
        g.moveTo(ax - 5, ay + 6);
        g.lineTo(ax, ay);
        g.lineTo(ax + 5, ay + 6);
        g.stroke();
      }
  });
}

function filmTop() {
  return canvasTex(256, 256, (g, w, h) => {
    kraft(g, w, h, 99);
    const tg = g.createLinearGradient(0, h / 2 - 24, 0, h / 2 + 24);
    tg.addColorStop(0, 'rgba(214,180,128,.9)');
    tg.addColorStop(0.5, 'rgba(236,208,160,.95)');
    tg.addColorStop(1, 'rgba(214,180,128,.9)');
    g.fillStyle = tg;
    for (let i = 1; i < 4; i++) g.fillRect(0, (h / 4) * i - 10, w, 20);
  });
}

function plateTex(p: string) {
  return canvasTex(512, 112, (g, w, h) => {
    g.fillStyle = '#111';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#f6cd1d';
    g.fillRect(5, 5, w - 10, h - 10);
    g.fillStyle = '#1d4fb3';
    g.fillRect(5, 5, 60, h - 10);
    g.fillStyle = '#fff';
    g.font = '700 26px system-ui';
    g.textAlign = 'center';
    g.fillText('IL', 35, h - 22);
    g.fillStyle = '#111';
    g.font = `700 74px ${FONT}`;
    g.direction = 'ltr';
    g.fillText(p, (w + 65) / 2, h / 2 + 26);
  });
}

function curtainTex(inside: boolean) {
  return canvasTex(1536, 768, (g, w, h) => {
    g.fillStyle = inside ? '#e9eeec' : '#0f6e56';
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < w; i += 48) {
      const s = 0.5 + 0.5 * Math.sin((i / 48) * 1.9);
      g.fillStyle = `rgba(0,0,0,${0.03 + s * 0.05})`;
      g.fillRect(i, 0, 24, h);
    }
    if (!inside) {
      g.fillStyle = '#fff';
      g.font = `700 210px ${FONT}`;
      g.textAlign = 'center';
      g.direction = 'ltr';
      g.fillText('Pplus', w / 2, h / 2 + 30);
      g.fillStyle = 'rgba(255,255,255,.85)';
      g.fillRect(0, h - 90, w, 16);
    }
    g.fillStyle = inside ? 'rgba(0,0,0,.25)' : 'rgba(0,0,0,.4)';
    for (let i = 60; i < w; i += 170) g.fillRect(i, h - 40, 22, 40);
  });
}

const FLOOR = 1.06;
export const BX0 = -1.62;
const PALLET_H = 0.144;
const LOAD_H = 1.25;

/* ── what trucks share ─────────────────────────────────────────────────── */

export type GhostState = 'ok' | 'over';
type LoadMats = { side: THREE.MeshStandardMaterial; end: THREE.MeshStandardMaterial; top: THREE.MeshStandardMaterial };

export interface TruckKit {
  M: TruckMaterials;
  curtainIn: THREE.MeshStandardMaterial;
  curtainOut: THREE.MeshStandardMaterial;
  blob: THREE.Texture;
  tires: { tire: THREE.BufferGeometry; rim: THREE.BufferGeometry };
  /** A Euro pallet (stringers, deck boards, bottom boards merged). */
  palletGeo: THREE.BufferGeometry;
  topTex: THREE.Texture;
  loadMats: Map<string, LoadMats>;
  /** Everything above (and the per-product materials made on demand): never freed with one truck. */
  shared: Set<object>;
}

/** The lamp glows more at night; the yard re-tunes it when its theme changes. */
const LAMP = { light: 0.8, dark: 2.4 } as const;

export function truckKit(theme: 'light' | 'dark'): TruckKit {
  const M = materials();
  M.lamp.emissiveIntensity = LAMP[theme];
  const curtainIn = new THREE.MeshStandardMaterial({ map: curtainTex(true), roughness: 0.85 });
  const curtainOut = new THREE.MeshStandardMaterial({ map: curtainTex(false), roughness: 0.55, side: THREE.DoubleSide });
  const blob = canvasTex(256, 128, (g, w, h) => {
    const gr = g.createRadialGradient(w / 2, h / 2, 4, w / 2, h / 2, w / 2);
    gr.addColorStop(0, 'rgba(0,0,0,.5)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.scale(1, 0.5);
    g.fillRect(0, 0, w, h * 2);
  });
  // Tyre with rounded shoulders (lathe), rim with a dish.
  const tp: THREE.Vector2[] = [];
  const R1 = 0.3;
  const R2 = 0.49;
  const HW = 0.16;
  const rr = 0.07;
  tp.push(new THREE.Vector2(R1, -HW));
  for (let a = 0; a <= 8; a++) {
    const t = -Math.PI / 2 + (a / 8) * (Math.PI / 2);
    tp.push(new THREE.Vector2(R2 - rr + Math.cos(t) * rr, -HW + rr + Math.sin(t) * rr));
  }
  for (let a = 0; a <= 8; a++) {
    const t = (a / 8) * (Math.PI / 2);
    tp.push(new THREE.Vector2(R2 - rr + Math.cos(t) * rr, HW - rr + Math.sin(t) * rr));
  }
  tp.push(new THREE.Vector2(R1, HW));
  const tires = {
    tire: new THREE.LatheGeometry(tp, 56),
    rim: new THREE.LatheGeometry(
      [new THREE.Vector2(0, 0.12), new THREE.Vector2(0.2, 0.12), new THREE.Vector2(0.26, 0.15), new THREE.Vector2(0.305, 0.15), new THREE.Vector2(0.305, -0.15), new THREE.Vector2(0, -0.15)],
      40,
    ),
  };
  // A Euro pallet: three stringers, five deck boards, three bottom boards (merged).
  const parts: THREE.BufferGeometry[] = [];
  for (const z of [-0.36, 0, 0.36]) parts.push(new THREE.BoxGeometry(1.2, 0.078, 0.1).translate(0, 0.061, z));
  for (let i = 0; i < 5; i++) parts.push(new THREE.BoxGeometry(1.2, 0.022, 0.12).translate(0, 0.133, -0.34 + i * 0.17).rotateY(0));
  for (const x of [-0.55, 0, 0.55]) parts.push(new THREE.BoxGeometry(0.1, 0.022, 0.8).translate(x, 0.011, 0));
  const palletGeo = mergeGeometries(parts.map((p) => p.toNonIndexed())) ?? new THREE.BoxGeometry(1.2, PALLET_H, 0.8);
  parts.forEach((p) => p.dispose());
  const topTex = filmTop();

  const shared = new Set<object>([...Object.values(M), curtainIn, curtainOut, blob, tires.tire, tires.rim, palletGeo, topTex]);
  for (const m of [curtainIn, curtainOut]) if (m.map) shared.add(m.map);
  return { M, curtainIn, curtainOut, blob, tires, palletGeo, topTex, loadMats: new Map(), shared };
}

export function disposeTruckKit(kit: TruckKit) {
  for (const o of kit.shared) (o as { dispose?: () => void }).dispose?.();
  kit.shared.clear();
  kit.loadMats.clear();
}

/** The carton materials of one product (shared by all its pallets on every truck). */
function loadMat(kit: TruckKit, p: TruckPallet): LoadMats {
  const key = `${p.itemId}|${p.color}|${p.label}`;
  let m = kit.loadMats.get(key);
  if (!m) {
    const seed = [...key].reduce((a, c) => a * 31 + c.charCodeAt(0), 7);
    const mk = (map: THREE.Texture) => new THREE.MeshStandardMaterial({ map, roughness: 0.85, emissive: new THREE.Color(0x0f6e56), emissiveIntensity: 0 });
    m = { side: mk(loadFace(p.label, p.color, 3, 4, seed)), end: mk(loadFace(p.label, p.color, 2, 4, seed + 1)), top: mk(kit.topTex) };
    kit.loadMats.set(key, m);
    for (const x of [m.side, m.end, m.top]) kit.shared.add(x);
    for (const x of [m.side.map, m.end.map]) if (x) kit.shared.add(x);
  }
  return m;
}

function makePallet(kit: TruckKit, p: TruckPallet, px: number, pz: number) {
  const g = new THREE.Group();
  const base = new THREE.Mesh(kit.palletGeo, kit.M.wood);
  base.castShadow = true;
  base.receiveShadow = true;
  if (px < pz) base.rotation.y = Math.PI / 2;
  g.add(base);
  const h = Math.max(0.25, LOAD_H * p.fill);
  const m = loadMat(kit, p);
  const side = m.side.clone();
  const end = m.end.clone();
  if (side.map) {
    side.map = side.map.clone();
    side.map.repeat.set(1, h / LOAD_H);
    side.map.needsUpdate = true;
  }
  if (end.map) {
    end.map = end.map.clone();
    end.map.repeat.set(1, h / LOAD_H);
    end.map.needsUpdate = true;
  }
  const load = new THREE.Mesh(new RoundedBoxGeometry(px - 0.04, h, pz - 0.04, 2, 0.015), [end, end, m.top, m.top, side, side]);
  load.position.y = PALLET_H + h / 2;
  load.castShadow = true;
  load.receiveShadow = true;
  g.add(load);
  const film = new THREE.Mesh(new RoundedBoxGeometry(px - 0.02, h + 0.02, pz - 0.02, 3, 0.04), kit.M.film);
  film.position.y = PALLET_H + h / 2;
  g.add(film);
  g.userData = { itemId: p.itemId, mats: [side, end] };
  g.traverse((o) => (o.userData.itemId = p.itemId));
  return g;
}

/** Frees the geometry, materials and textures a truck made for itself — never the kit's. */
function disposeOwned(root: THREE.Object3D, kit: TruckKit, keep: Set<object>) {
  const free = (o: object) => !kit.shared.has(o) && !keep.has(o);
  root.traverse((o) => {
    const x = o as THREE.Mesh;
    if (!x.geometry && !x.material) return;
    if (x.geometry && free(x.geometry)) x.geometry.dispose();
    const m = x.material as THREE.Material | THREE.Material[] | undefined;
    for (const mat of m ? (Array.isArray(m) ? m : [m]) : []) {
      if (!free(mat)) continue;
      const map = (mat as THREE.MeshStandardMaterial).map;
      if (map && free(map)) map.dispose();
      mat.dispose();
    }
  });
}

/* ── one truck ─────────────────────────────────────────────────────────── */

interface BuiltTruck {
  body: THREE.Group;
  cargo: THREE.Group;
  wheels: THREE.Group[];
  bunch: THREE.Group;
  curtain: THREE.Mesh;
  roof: THREE.Mesh;
  hit: THREE.Mesh;
  bx1: number;
  top: number;
}

type Drive = null | { phase: 'curtain' | 'go' | 'arrive' | 'open' | 'relocate'; t0: number; from?: number; start?: THREE.Vector3 };

function truckKey(t: TruckSpec) {
  return `${t.id}|${t.kind}|${t.length}|${t.width}|${t.height}|${t.plate}|${t.name}`;
}

function buildTruck(t: TruckSpec, kit: TruckKit, root: THREE.Group): BuiltTruck {
  const { M, curtainIn, curtainOut, blob, tires } = kit;
  const light = t.kind === 'light';
  const heavy = t.kind === 'heavy';
  const L = t.length;
  const Wd = t.width;
  const H = t.height;
  const cw = light ? 2.02 : 2.3;
  const ch = light ? 1.82 : 2.05;
  const BX1 = BX0 + L;
  const BCX = (BX0 + BX1) / 2;
  const TOP = FLOOR + H;
  const ZH = Wd / 2 + 0.06;
  const body = new THREE.Group();
  const wheelsG = new THREE.Group();
  root.add(body, wheelsG);
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[], x: number, y: number, z: number, o: { rx?: number; ry?: number; rz?: number; cast?: boolean; parent?: THREE.Object3D } = {}) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    if (o.rx) m.rotation.x = o.rx;
    if (o.ry) m.rotation.y = o.ry;
    if (o.rz) m.rotation.z = o.rz;
    m.castShadow = o.cast !== false;
    m.receiveShadow = true;
    (o.parent ?? body).add(m);
    return m;
  };
  const RB = (x: number, y: number, z: number, r = 0.04, s = 3) => new RoundedBoxGeometry(x, y, z, s, r);

  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(BX1 + 4.6, Wd + 1.6), new THREE.MeshBasicMaterial({ map: blob, transparent: true, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set((BX1 - 3.9) / 2, 0.012, 0);
  root.add(shadow);

  // chassis, tank, guards
  for (const z of [0.46, -0.46]) add(new THREE.BoxGeometry(BX1 + 3.4, 0.22, 0.18), M.steel, (BX1 - 3.45) / 2, 0.72, z);
  add(new THREE.CylinderGeometry(0.24, 0.24, 0.95, 28), M.chrome, -0.75, 0.56, 0.8, { rz: Math.PI / 2 });
  add(RB(0.12, 0.14, Wd, 0.03), M.plastic, BX1 + 0.02, 0.6, 0);
  const rearX = BX1 - (light ? 0.95 : 1.2);
  const gLen = Math.max(0.5, rearX - 1.0);
  for (const z of [ZH - 0.02, -(ZH - 0.02)]) {
    add(RB(gLen, 0.06, 0.05, 0.02), M.plastic, 0.3 + gLen / 2 - 0.25, 0.78, z);
    add(RB(gLen, 0.06, 0.05, 0.02), M.plastic, 0.3 + gLen / 2 - 0.25, 0.56, z);
  }

  // wheels
  const wheels: THREE.Group[] = [];
  const hubG = new THREE.CylinderGeometry(0.09, 0.11, 0.08, 20);
  const nutG = new THREE.CylinderGeometry(0.022, 0.022, 0.06, 6);
  const tz = light ? 0.84 : 0.98;
  const wheel = (x: number, z: number, dual: boolean) => {
    const w = new THREE.Group();
    w.position.set(x, 0.49, z);
    wheelsG.add(w);
    const inner = new THREE.Group();
    inner.rotation.x = Math.PI / 2;
    w.add(inner);
    const tire = new THREE.Mesh(tires.tire, M.rubber);
    tire.castShadow = true;
    inner.add(tire);
    const rim = new THREE.Mesh(tires.rim, M.chrome);
    rim.scale.y = z > 0 ? 1 : -1;
    inner.add(rim);
    const hub = new THREE.Mesh(hubG, M.steel);
    hub.position.y = (z > 0 ? 1 : -1) * 0.15;
    inner.add(hub);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const n = new THREE.Mesh(nutG, M.steel);
      n.position.set(Math.cos(a) * 0.17, (z > 0 ? 1 : -1) * 0.155, Math.sin(a) * 0.17);
      inner.add(n);
    }
    wheels.push(w);
    if (dual) wheel(x, z - (z > 0 ? 0.34 : -0.34), false);
  };
  wheel(-2.85, tz, false);
  wheel(-2.85, -tz, false);
  wheel(rearX, tz, !light);
  wheel(rearX, -tz, !light);
  if (heavy) {
    wheel(rearX - 1.3, tz, true);
    wheel(rearX - 1.3, -tz, true);
  }
  const arch = new THREE.TorusGeometry(0.58, 0.05, 8, 28, Math.PI);
  for (const z of [cw / 2 + 0.02, -(cw / 2 + 0.02)]) add(arch, M.plastic, -2.85, 0.49, z);
  for (const x of heavy ? [rearX, rearX - 1.3] : [rearX]) for (const z of [ZH, -ZH]) add(RB(1.2, 0.06, 0.44, 0.02), M.plastic, x, 1.06, z * 0.9);

  // cab: extruded side profile with a raked windscreen
  const s = new THREE.Shape();
  s.moveTo(0.08, 0);
  s.lineTo(1.88, 0);
  s.lineTo(1.88, ch - 0.12);
  s.quadraticCurveTo(1.88, ch, 1.76, ch);
  s.lineTo(0.46, ch);
  s.quadraticCurveTo(0.3, ch, 0.25, ch - 0.14);
  s.lineTo(0.07, ch * 0.5);
  s.lineTo(0.02, ch * 0.44);
  s.lineTo(0, 0.16);
  s.quadraticCurveTo(0, 0, 0.08, 0);
  const cabG = new THREE.ExtrudeGeometry(s, { depth: cw - 0.14, bevelEnabled: true, bevelThickness: 0.07, bevelSize: 0.07, bevelSegments: 5, curveSegments: 16 });
  cabG.translate(0, 0, -(cw - 0.14) / 2);
  const cabX = -3.75;
  const cabY = 0.95;
  add(cabG, M.paint, cabX, cabY, 0);
  const ws = Math.hypot(0.18, ch - 0.14 - ch * 0.5);
  const wa = Math.atan2(0.18, ch - 0.14 - ch * 0.5);
  add(RB(0.03, ws - 0.06, cw - 0.18, 0.03), M.glass, cabX + 0.07, cabY + (ch - 0.14 + ch * 0.5) / 2, 0, { rz: -wa });
  for (const sg of [1, -1]) {
    add(RB(0.82, ch * 0.34, 0.03, 0.03), M.glass, cabX + 0.95, cabY + ch * 0.7, sg * (cw / 2 + 0.005));
    add(new THREE.BoxGeometry(1.86, 0.16, 0.02), M.green, cabX + 0.95, cabY + 0.64, sg * (cw / 2 + 0.008), { cast: false });
    add(RB(0.36, 0.05, 0.04, 0.02), M.plastic, cabX + 1.2, cabY + 0.95, sg * (cw / 2 + 0.02));
    add(RB(0.03, 0.03, 0.36), M.plastic, cabX + 0.12, cabY + ch * 0.72, sg * (cw / 2 + 0.18));
    add(RB(0.07, 0.44, 0.17, 0.03), M.plastic, cabX + 0.12, cabY + ch * 0.66, sg * (cw / 2 + 0.36));
    add(RB(0.08, 0.07, 0.18, 0.03), M.amber, cabX + 0.04, cabY + 0.6, sg * (cw / 2 - 0.12));
    add(RB(0.5, 0.08, 0.22, 0.03), M.plastic, cabX + 0.6, cabY - 0.12, sg * (cw / 2 - 0.05));
    add(RB(0.06, 0.15, 0.32, 0.04), M.lamp, cabX - 0.02, cabY + 0.34, sg * (cw / 2 - 0.3));
  }
  add(new THREE.BoxGeometry(0.02, 0.16, cw - 0.1), M.green, cabX - 0.008, cabY + 0.64, 0, { cast: false });
  add(RB(0.06, ch * 0.24, cw * 0.7, 0.03), M.plastic, cabX - 0.02, cabY + 0.3, 0);
  for (let i = 0; i < 4; i++) add(new THREE.BoxGeometry(0.02, 0.025, cw * 0.66), M.steel, cabX - 0.05, cabY + 0.2 + i * 0.07, 0, { cast: false });
  add(RB(0.3, 0.3, cw + 0.06, 0.06), M.plastic, cabX + 0.08, cabY - 0.02, 0);
  if (!light) add(RB(0.6, 0.5, cw - 0.1, 0.16, 4), M.paint, cabX + 1.35, cabY + ch + 0.18, 0);
  const plate = new THREE.MeshStandardMaterial({ map: plateTex(t.plate), roughness: 0.5 });
  const pf = new THREE.Mesh(new THREE.PlaneGeometry(0.52, 0.115), plate);
  pf.position.set(cabX - 0.075, cabY + 0.02, 0);
  pf.rotation.y = -Math.PI / 2;
  body.add(pf);
  const decal = new THREE.Mesh(
    new THREE.PlaneGeometry(1.15, 0.5),
    new THREE.MeshStandardMaterial({
      transparent: true,
      roughness: 0.4,
      map: canvasTex(512, 224, (g, w) => {
        g.fillStyle = '#0f6e56';
        g.beginPath();
        g.roundRect(14, 40, 120, 120, 26);
        g.fill();
        g.fillStyle = '#fff';
        g.font = `700 88px ${FONT}`;
        g.textAlign = 'center';
        g.fillText('P', 74, 132);
        g.fillStyle = '#16202a';
        g.font = `700 92px ${FONT}`;
        g.textAlign = 'left';
        g.fillText('Pplus', 156, 134);
        g.font = `500 34px ${FONT}`;
        g.direction = 'rtl';
        g.textAlign = 'right';
        g.fillStyle = '#4a5660';
        g.fillText(t.name, w - 20, 200);
      }),
    }),
  );
  decal.position.set(cabX + 1.05, cabY + 1.05, cw / 2 + 0.072);
  body.add(decal);

  // cargo body: floor, headboard, roof, rails, closed rear doors (backed onto the dock)
  const floorMat = new THREE.MeshStandardMaterial({
    roughness: 0.8,
    map: canvasTex(1024, 512, (g, w, h) => {
      g.fillStyle = '#8a6440';
      g.fillRect(0, 0, w, h);
      const r = rnd(3);
      for (let i = 0; i < h; i += 64) {
        g.fillStyle = `hsl(28,${30 + r() * 10}%,${30 + r() * 8}%)`;
        g.fillRect(0, i, w, 60);
        g.fillStyle = 'rgba(0,0,0,.35)';
        g.fillRect(0, i + 60, w, 4);
      }
    }),
  });
  add(new THREE.BoxGeometry(L, 0.14, Wd + 0.1), [M.steel, M.steel, floorMat, M.steel, M.steel, M.steel], BCX, FLOOR - 0.07, 0);
  add(RB(0.1, H + 0.14, Wd + 0.12, 0.05), M.paint, BX0 + 0.05, FLOOR + H / 2, 0);
  for (const z of [ZH, -ZH]) add(RB(0.1, H + 0.1, 0.1, 0.03), M.paint, BX0 + 0.05, FLOOR + H / 2, z);
  const roof = add(RB(L, 0.08, Wd + 0.12, 0.03), M.paint, BCX, TOP + 0.1, 0);
  roof.name = 'roof';
  add(RB(L, 0.12, 0.07, 0.03), M.paint, BCX, TOP, ZH);
  add(RB(L, 0.1, 0.07, 0.03), M.plastic, BCX, FLOOR + 0.03, ZH);
  for (const z of [ZH - 0.03, -(ZH - 0.03)]) add(RB(0.12, H + 0.1, 0.12, 0.03), M.paint, BX1 - 0.06, FLOOR + H / 2, z);
  add(RB(0.06, H, Wd, 0.03), M.paint, BX1 - 0.03, FLOOR + H / 2, 0);
  for (const z of [-0.4, 0.4]) add(new THREE.CylinderGeometry(0.018, 0.018, H - 0.2, 8), M.chrome, BX1 + 0.02, FLOOR + H / 2, z);
  for (const z of [Wd / 2 - 0.2, -(Wd / 2 - 0.2)]) add(RB(0.06, 0.22, 0.14, 0.03), M.tail, BX1 + 0.02, 0.86, z);
  const pr = new THREE.Mesh(new THREE.PlaneGeometry(0.52, 0.115), plate);
  pr.position.set(BX1 + 0.09, 0.62, 0);
  pr.rotation.y = Math.PI / 2;
  body.add(pr);
  add(new THREE.BoxGeometry(L - 0.14, H, 0.03), [M.paint, M.paint, M.paint, M.paint, curtainIn, curtainOut], BCX, FLOOR + H / 2, -(ZH + 0.02));
  const bunch = new THREE.Group();
  bunch.name = 'bunch';
  body.add(bunch);
  const fold = new THREE.MeshStandardMaterial({ color: 0x0f6e56, roughness: 0.6 });
  for (let i = 0; i < 7; i++) {
    const f = new THREE.Mesh(RB(0.07, H - 0.05, 0.1, 0.03), fold);
    f.position.set(BX1 - 0.2 - i * 0.06, FLOOR + H / 2, ZH + 0.03 + (i % 2 ? 0.04 : -0.01));
    f.rotation.y = i % 2 ? 0.5 : -0.5;
    f.castShadow = true;
    bunch.add(f);
  }
  const ncg = new THREE.PlaneGeometry(L - 0.14, H);
  ncg.translate(-(L - 0.14) / 2, 0, 0);
  const curtain = new THREE.Mesh(ncg, curtainOut);
  curtain.position.set(BX1 - 0.07, FLOOR + H / 2, ZH + 0.05);
  curtain.name = 'curtain';
  curtain.scale.x = 0.001;
  curtain.visible = false;
  body.add(curtain);

  const cargo = new THREE.Group();
  body.add(cargo);
  const hit = new THREE.Mesh(new THREE.BoxGeometry(BX1 + 3.9, TOP + 0.4, Wd + 0.6), M.hit);
  hit.userData.noMute = true;
  hit.position.set((BX1 - 3.85) / 2, (TOP + 0.4) / 2, 0);
  root.add(hit);

  return { body, cargo, wheels, bunch, curtain, roof, hit, bx1: BX1, top: TOP };
}

/** Where a pallet spot sits on the truck floor (truck-local), and its footprint. */
export function spotPlace(t: TruckSpec, spot: number) {
  const g = palletGrid(t.length, t.width);
  const px = g.along ? PALLET_LONG : PALLET_SHORT;
  const pz = g.along ? PALLET_SHORT : PALLET_LONG;
  const col = Math.floor(spot / Math.max(1, g.rows));
  const row = spot % Math.max(1, g.rows);
  const spareZ = (t.width - g.rows * pz) / (g.rows + 1);
  const x = BX0 + 0.12 + 0.02 + col * (px + 0.015) + px / 2;
  const z = -t.width / 2 + spareZ * (row + 1) + pz * row + pz / 2;
  return { x, z, px, pz };
}

/** How see-through another shipment's truck is. */
const MUTED_OPACITY = 0.38;
const GREEN = 0x0f6e56;
const RED = 0xd32f2f;

export class TruckModel {
  readonly root = new THREE.Group();
  spec: TruckSpec;
  /** Truck-local x of the rear end of the cargo box (the doors). */
  bx1 = 0;
  /** Truck-local y of the roof line. */
  top = 0;
  /** Where the truck parks (world); the caller fills it in, `arrive` drives to it. */
  home = new THREE.Vector3();

  private b!: BuiltTruck;
  private ghost = new THREE.Group();
  private reserved = new THREE.Group();
  private ghostFill = new THREE.MeshBasicMaterial({ color: GREEN, transparent: true, opacity: 0.28, depthWrite: false });
  private ghostEdge = new THREE.LineBasicMaterial({ color: GREEN });
  private reservedEdge = new THREE.LineBasicMaterial({ color: GREEN, transparent: true, opacity: 0.4, depthWrite: false });
  private overEdge = new THREE.LineBasicMaterial({ color: RED, transparent: true, opacity: 0.9, depthWrite: false });
  private unitEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
  private ghostSpot: number | null = null;
  private ghostState: GhostState = 'ok';
  private reservedSpots: number[] = [];
  private overSpots: number[] = [];
  private muted = false;
  private muteCache = new Map<THREE.Material, THREE.Material>();
  private pallets = new Map<string, { mesh: THREE.Group; target: THREE.Vector3; born: number }>();
  private sag = 0;
  private drive: Drive = null;
  private onDone: (() => void) | null = null;
  private last = 0;

  constructor(
    spec: TruckSpec,
    private kit: TruckKit,
  ) {
    this.spec = spec;
    this.build();
    this.syncPallets();
  }

  /* ── building ── */

  /** Materials and geometry that outlive a rebuild (they belong to the model, not to the built truck). */
  private get own() {
    return new Set<object>([this.ghostFill, this.ghostEdge, this.reservedEdge, this.overEdge, this.unitEdges]);
  }

  private build() {
    this.b = buildTruck(this.spec, this.kit, this.root);
    this.bx1 = this.b.bx1;
    this.top = this.b.top;
    this.ghost = new THREE.Group();
    this.ghost.name = 'ghost';
    this.ghost.userData.noMute = true;
    this.ghost.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.ghostFill), new THREE.LineSegments(this.unitEdges, this.ghostEdge));
    this.reserved = new THREE.Group();
    this.reserved.name = 'reserved';
    this.b.cargo.add(this.ghost, this.reserved);
    this.drawGhost();
    this.drawReserved();
    this.applyMute();
  }

  private clearBuilt() {
    this.setMutedMaterials(false);
    disposeOwned(this.root, this.kit, this.own);
    for (const m of this.muteCache.values()) m.dispose();
    this.muteCache.clear();
    this.root.clear();
    this.pallets.clear();
    this.drive = null;
    this.finishDrive();
    this.sag = 0;
    this.root.visible = true;
  }

  /** Tells whoever started the drive that it is over (it ended, or the truck was rebuilt or removed). */
  private finishDrive() {
    const cb = this.onDone;
    this.onDone = null;
    cb?.();
  }

  /** New pallets or a changed spec are applied in place; a different truck is rebuilt inside the same `root`. */
  update(spec: TruckSpec) {
    const rebuild = truckKey(spec) !== truckKey(this.spec);
    this.spec = spec;
    if (rebuild) {
      this.clearBuilt();
      this.build();
    }
    this.syncPallets();
    this.drawGhost();
    this.drawReserved();
    this.applyMute();
  }

  private syncPallets() {
    const seen = new Set<string>();
    const now = performance.now();
    let born = 0;
    const spec = this.spec;
    spec.pallets.forEach((p, i) => {
      if (p.spot == null) return;
      const key = `${i}|${p.itemId}|${p.fill.toFixed(2)}|${p.color}|${p.label}`;
      seen.add(key);
      const place = spotPlace(spec, p.spot);
      const target = new THREE.Vector3(place.x, FLOOR, place.z);
      const cur = this.pallets.get(key);
      if (cur) {
        cur.target.copy(target);
        return;
      }
      const mesh = makePallet(this.kit, p, place.px, place.pz);
      // Comes in through the open side, as a forklift would bring it.
      mesh.position.set(place.x, FLOOR + 1.2, place.z + spec.width / 2 + 2.6);
      mesh.visible = false;
      this.b.cargo.add(mesh);
      this.pallets.set(key, { mesh, target, born: now + (reduceMotion() ? 0 : born++ * 60) });
    });
    for (const [key, v] of this.pallets) {
      if (seen.has(key)) continue;
      this.b.cargo.remove(v.mesh);
      this.setMutedMaterials(false, v.mesh);
      disposeOwned(v.mesh, this.kit, this.own);
      this.pallets.delete(key);
    }
  }

  /* ── where things are ── */

  /** World position of the centre of a pallet spot, on the truck floor. */
  spotWorld(spot: number): THREE.Vector3 {
    const p = spotPlace(this.spec, spot);
    this.b.cargo.updateWorldMatrix(true, false);
    return this.b.cargo.localToWorld(new THREE.Vector3(p.x, FLOOR, p.z));
  }

  /** The loaded pallets (each carries `userData.itemId`) a click or a ray can land on. */
  pickables(): THREE.Object3D[] {
    return this.b.cargo.children.filter((c) => c.visible && c !== this.ghost && c !== this.reserved);
  }

  /** The invisible box around the whole truck: a hit on it (and on no pallet) means "this truck". */
  get hit(): THREE.Object3D {
    return this.b.hit;
  }

  /** World point above the pallets of one product (for its popover), or null when none is loaded. */
  itemTop(itemId: string): THREE.Vector3 | null {
    const box = new THREE.Box3();
    let any = false;
    for (const c of this.b.cargo.children) {
      if (c.visible && c.userData.itemId === itemId) {
        box.expandByObject(c);
        any = true;
      }
    }
    return any ? new THREE.Vector3((box.min.x + box.max.x) / 2, box.max.y, (box.min.z + box.max.z) / 2) : null;
  }

  /** Lights the pallets of one product (null: none). */
  setHighlight(itemId: string | null) {
    this.b.cargo.traverse((o) => {
      const mats = (o.userData as { mats?: THREE.MeshStandardMaterial[] }).mats;
      if (mats) for (const m of mats) m.emissiveIntensity = itemId && o.userData.itemId === itemId ? 0.3 : 0;
    });
  }

  setRoofVisible(on: boolean) {
    this.b.roof.visible = on;
  }

  get driving() {
    return this.drive != null;
  }

  /* ── ghost and reserved spots ── */

  /** A see-through pallet where the next one would go (null hides it); red when it would be over the limit. */
  setGhost(spot: number | null, state: GhostState) {
    this.ghostSpot = spot;
    this.ghostState = state;
    this.drawGhost();
  }

  private drawGhost() {
    const red = this.ghostState === 'over';
    this.ghostFill.color.setHex(red ? RED : GREEN);
    this.ghostEdge.color.setHex(red ? RED : GREEN);
    if (this.ghostSpot == null) {
      this.ghost.visible = false;
      return;
    }
    const place = spotPlace(this.spec, this.ghostSpot);
    this.ghost.scale.set(place.px - 0.02, LOAD_H + PALLET_H, place.pz - 0.02);
    this.ghost.position.set(place.x, FLOOR + (LOAD_H + PALLET_H) / 2, place.z);
    this.ghost.visible = true;
  }

  /** Faint outlines on spots held for pallets that are not loaded yet; `overSpots` pulse red. */
  setReserved(spots: number[], overSpots: number[]) {
    this.reservedSpots = spots;
    this.overSpots = overSpots;
    this.drawReserved();
  }

  private drawReserved() {
    this.reserved.clear();
    const over = new Set(this.overSpots);
    for (const s of this.reservedSpots) {
      const place = spotPlace(this.spec, s);
      const line = new THREE.LineSegments(this.unitEdges, over.has(s) ? this.overEdge : this.reservedEdge);
      line.scale.set(place.px - 0.02, LOAD_H + PALLET_H, place.pz - 0.02);
      line.position.set(place.x, FLOOR + (LOAD_H + PALLET_H) / 2, place.z);
      this.reserved.add(line);
    }
  }

  /* ── curtain ── */

  /** 1: open (the curtain bunched at the rear, cargo visible); 0: drawn shut along the side. */
  setCurtains(open: number) {
    const closed = 1 - THREE.MathUtils.clamp(open, 0, 1);
    this.b.curtain.scale.x = Math.max(0.001, closed);
    this.b.curtain.visible = closed > 0.001;
    this.b.bunch.visible = closed < 0.15;
  }

  /* ── driving off and in ── */

  /** Draws the curtain, drives away and hides the truck; `onDone` fires when the drive ends. */
  driveOff(onDone: () => void, delayMs = 0) {
    if (reduceMotion()) {
      onDone();
      return;
    }
    this.onDone = onDone;
    this.drive = { phase: 'curtain', t0: performance.now() + delayMs };
    this.b.curtain.visible = true;
  }

  /** Comes back in from the road to `home`, then opens the curtain. */
  arrive(delayMs = 0) {
    this.root.visible = true;
    this.root.position.copy(this.home).add(new THREE.Vector3(0, 0, 40));
    this.b.curtain.visible = true;
    this.b.curtain.scale.x = 1;
    this.b.bunch.visible = false;
    this.drive = { phase: 'arrive', t0: performance.now() + delayMs };
  }

  /** Backs from where it stands to `home` (a ramp that has just freed up), steering along the way. */
  driveHome() {
    if (reduceMotion() || this.root.position.distanceToSquared(this.home) < 1e-4) {
      this.root.position.copy(this.home);
      return;
    }
    this.drive = { phase: 'relocate', t0: performance.now(), start: this.root.position.clone() };
  }

  /* ── muting (other shipments' trucks) ── */

  setMuted(on: boolean) {
    if (on === this.muted) return;
    this.muted = on;
    this.applyMute();
  }

  private mutedOf(m: THREE.Material) {
    let c = this.muteCache.get(m);
    if (!c) {
      c = m.clone();
      c.transparent = true;
      c.opacity = m.opacity * MUTED_OPACITY;
      c.depthWrite = false;
      this.muteCache.set(m, c);
    }
    return c;
  }

  private applyMute() {
    this.setMutedMaterials(this.muted);
  }

  /** Swaps every surface (of `scope`, default the whole truck) to its see-through twin, or back. */
  private setMutedMaterials(on: boolean, scope: THREE.Object3D = this.root) {
    scope.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || o.userData.noMute || o === this.b?.hit || o.parent === this.ghost) return;
      const orig = o.userData.unmuted as THREE.Material | THREE.Material[] | undefined;
      if (on && !orig) {
        o.userData.unmuted = o.material;
        o.material = Array.isArray(o.material) ? o.material.map((m: THREE.Material) => this.mutedOf(m)) : this.mutedOf(o.material);
      } else if (!on && orig) {
        o.material = orig;
        delete o.userData.unmuted;
      }
    });
  }

  /* ── per frame ── */

  /** Advances the animations to `now` (ms, as `requestAnimationFrame` gives it); true while anything still moves. */
  tick(now: number): boolean {
    const dt = this.last ? Math.min(0.05, (now - this.last) / 1000) : 1 / 60;
    this.last = now;
    const b = this.b;
    let moving = false;
    const k = 1 - Math.exp(-dt * 10);
    const sagTarget = -0.09 * Math.min(1.35, this.spec.loadRatio);
    if (Math.abs(this.sag - sagTarget) > 1e-4) {
      this.sag += (sagTarget - this.sag) * (1 - Math.exp(-dt * 5));
      b.body.position.y = this.sag;
      moving = true;
    }
    for (const v of this.pallets.values()) {
      if (now < v.born) continue;
      if (!v.mesh.visible) v.mesh.visible = true;
      if (v.mesh.position.distanceToSquared(v.target) > 1e-6) {
        v.mesh.position.lerp(v.target, reduceMotion() ? 1 : k);
        moving = true;
      }
    }
    if (this.ghost.visible) {
      this.ghostFill.opacity = this.ghostState === 'over' ? 0.3 + 0.2 * Math.sin(now / 110) : 0.2 + 0.12 * Math.sin(now / 180);
      moving = true;
    }
    if (this.overSpots.length && this.reserved.children.length) {
      this.overEdge.opacity = 0.65 + 0.35 * Math.sin(now / 130);
      moving = true;
    }
    const d = this.drive;
    if (d && now >= d.t0) {
      moving = true;
      const s = (now - d.t0) / 1000;
      if (d.phase === 'curtain') {
        const p = Math.min(1, s / 0.7);
        b.curtain.scale.x = Math.max(0.001, ease(p));
        b.bunch.visible = p < 0.15;
        if (p >= 1) this.drive = { phase: 'go', t0: now, from: this.root.position.z };
      } else if (d.phase === 'go') {
        const p = Math.min(1, s / 2.2);
        const z = (d.from ?? 0) + easeIn(p) * 45;
        const dz = z - this.root.position.z;
        this.root.position.z = z;
        for (const w of b.wheels) w.rotation.z -= dz / 0.49;
        if (p >= 1) {
          this.drive = null;
          this.root.visible = false;
        }
      } else if (d.phase === 'relocate' && d.start) {
        const from = d.start;
        const dist = Math.hypot(this.home.x - from.x, this.home.z - from.z);
        const p = Math.min(1, s / Math.max(1.6, Math.min(4, dist / 6)));
        const at = (q: number) => ({ x: from.x + (this.home.x - from.x) * ease(q), z: from.z + (this.home.z - from.z) * q });
        const a = at(p);
        const b2 = at(Math.min(1, p + 0.01));
        const dz = a.z - this.root.position.z;
        this.root.position.x = a.x;
        this.root.position.z = a.z;
        // Rear first: local +x points along the motion, which is the plain quarter turn when the path is straight.
        if (p < 1 && (b2.x !== a.x || b2.z !== a.z)) this.root.rotation.y = Math.atan2(-(b2.z - a.z), b2.x - a.x);
        else this.root.rotation.y = Math.PI / 2;
        for (const w of b.wheels) w.rotation.z -= dz / 0.49;
        if (p >= 1) {
          this.root.position.copy(this.home);
          this.drive = null;
        }
      } else if (d.phase === 'arrive') {
        const p = Math.min(1, s / 1.7);
        const z = this.home.z + 40 * (1 - ease(p));
        const dz = z - this.root.position.z;
        this.root.position.z = z;
        for (const w of b.wheels) w.rotation.z -= dz / 0.49;
        if (p >= 1) this.drive = { phase: 'open', t0: now };
      } else {
        const p = Math.min(1, s / 0.6);
        b.curtain.scale.x = Math.max(0.001, 1 - ease(p));
        b.bunch.visible = p > 0.85;
        if (p >= 1) {
          b.curtain.visible = false;
          this.drive = null;
        }
      }
      if (!this.drive) this.finishDrive();
    }
    return moving;
  }

  /** Takes the truck out of its scene and frees what it made (the kit stays). */
  dispose() {
    this.root.removeFromParent();
    this.clearBuilt();
    for (const o of this.own) (o as { dispose?: () => void }).dispose?.();
  }
}
