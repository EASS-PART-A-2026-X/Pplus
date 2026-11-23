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
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Layout } from '@/features/warehouse/model';
import { BAY_W, LEVEL_H, RACK_D, rackSize } from '@/features/warehouse/model';
import { PALLET_LONG, PALLET_SHORT, palletGrid, type VehicleKind } from './load';

export interface YardPallet {
  itemId: string;
  /** `#rrggbb` of the product (its bag colour), or null for clear / unknown. */
  color: string | null;
  /** Short text printed on the carton labels, e.g. "75×90". */
  label: string;
  fill: number;
  spot: number | null;
}

export interface YardTruck {
  id: string;
  name: string;
  plate: string;
  kind: VehicleKind;
  length: number;
  width: number;
  height: number;
  /** 0 (empty) … 1 (at payload) … >1 (over): drives the suspension sag. */
  loadRatio: number;
  pallets: YardPallet[];
}

export type YardView = 'truck' | 'inside' | 'top' | 'yard';
export type YardTheme = 'light' | 'dark';
export interface YardHit {
  truck: number;
  itemId: string | null;
}

const reduceMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const ease = (t: number) => 1 - Math.pow(1 - t, 3);
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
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

/* ── palette per theme ─────────────────────────────────────────────────── */

const THEME = {
  light: { sky: 0xd6dedb, yard: '#a9b1ae', yardGrain: 'rgba(0,0,0,.05)', paint: '#e3b43c', slab: 0xe7ece9, wall: 0xc9d1ce, wallTop: 0x0f6e56, hemi: 0.55, sun: 2.6, env: 0.75, lamp: 1.2 },
  dark: { sky: 0x10161a, yard: '#1f272c', yardGrain: 'rgba(255,255,255,.035)', paint: '#b98d2c', slab: 0x2a343b, wall: 0x36424a, wallTop: 0x0f6e56, hemi: 0.28, sun: 1.4, env: 0.42, lamp: 2.4 },
} as const;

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
    ghost: new THREE.MeshBasicMaterial({ color: 0x0f6e56, transparent: true, opacity: 0.28, depthWrite: false }),
    ghostLine: new THREE.LineBasicMaterial({ color: 0x0f6e56 }),
    hit: new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false }),
  };
}
type Mats = ReturnType<typeof materials>;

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

/* ── one truck ─────────────────────────────────────────────────────────── */

const FLOOR = 1.06;
const BX0 = -1.62;
const PALLET_H = 0.144;
const LOAD_H = 1.25;

interface TruckObj {
  spec: YardTruck;
  key: string;
  root: THREE.Group;
  body: THREE.Group;
  cargo: THREE.Group;
  wheels: THREE.Group[];
  bunch: THREE.Group;
  curtain: THREE.Mesh;
  roof: THREE.Mesh;
  hit: THREE.Mesh;
  ghost: THREE.Group;
  bx1: number;
  top: number;
  sag: number;
  home: THREE.Vector3;
  drive: null | { phase: 'curtain' | 'go' | 'arrive' | 'open'; t0: number; from?: number };
  pallets: Map<string, { mesh: THREE.Group; target: THREE.Vector3; born: number }>;
}

function truckKey(t: YardTruck) {
  return `${t.id}|${t.kind}|${t.length}|${t.width}|${t.height}|${t.plate}|${t.name}`;
}

function buildTruck(t: YardTruck, M: Mats, curtainIn: THREE.Material, curtainOut: THREE.Material, blob: THREE.Texture, tires: { tire: THREE.BufferGeometry; rim: THREE.BufferGeometry }): TruckObj {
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
  const root = new THREE.Group();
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
  curtain.scale.x = 0.001;
  curtain.visible = false;
  body.add(curtain);

  const cargo = new THREE.Group();
  body.add(cargo);
  const ghost = new THREE.Group();
  const gb = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), M.ghost);
  const ge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), M.ghostLine);
  ghost.add(gb, ge);
  ghost.visible = false;
  cargo.add(ghost);
  const hit = new THREE.Mesh(new THREE.BoxGeometry(BX1 + 3.9, TOP + 0.4, Wd + 0.6), M.hit);
  hit.position.set((BX1 - 3.85) / 2, (TOP + 0.4) / 2, 0);
  root.add(hit);

  return { spec: t, key: truckKey(t), root, body, cargo, wheels, bunch, curtain, roof, hit, ghost, bx1: BX1, top: TOP, sag: 0, home: new THREE.Vector3(), drive: null, pallets: new Map() };
}

/** Where a pallet spot sits on the truck floor (truck-local), and its footprint. */
function spotPlace(t: YardTruck, spot: number) {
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

/* ── the scene ─────────────────────────────────────────────────────────── */

export class YardScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(32, 1, 0.1, 400);
  private controls: OrbitControls;
  private M = materials();
  private curtainIn = new THREE.MeshStandardMaterial({ map: curtainTex(true), roughness: 0.85 });
  private curtainOut = new THREE.MeshStandardMaterial({ map: curtainTex(false), roughness: 0.55, side: THREE.DoubleSide });
  private blob: THREE.Texture;
  private tires: { tire: THREE.BufferGeometry; rim: THREE.BufferGeometry };
  private hemi = new THREE.HemisphereLight(0xffffff, 0x9aa7a2, 0.55);
  private sun = new THREE.DirectionalLight(0xfff8ec, 2.6);
  private world = new THREE.Group();
  private building = new THREE.Group();
  private trucks: TruckObj[] = [];
  private docks: { x: number; label: string }[] = [];
  private layout: Layout | null = null;
  private themeName: YardTheme = 'light';
  private active = 0;
  private view: YardView = 'truck';
  private camAnim: null | { from: THREE.Vector3; to: THREE.Vector3; tf: THREE.Vector3; tt: THREE.Vector3; t0: number; dur: number } = null;
  private dirty = true;
  private raf = 0;
  private last = performance.now();
  private ro: ResizeObserver;
  private highlightId: string | null = null;
  private loadMats = new Map<string, { side: THREE.MeshStandardMaterial; end: THREE.MeshStandardMaterial; top: THREE.MeshStandardMaterial }>();
  private topTex = filmTop();
  private palletGeo: THREE.BufferGeometry;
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

    this.blob = canvasTex(256, 128, (g, w, h) => {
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
    this.tires = {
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
    this.palletGeo = mergeGeometries(parts.map((p) => p.toNonIndexed())) ?? new THREE.BoxGeometry(1.2, PALLET_H, 0.8);
    parts.forEach((p) => p.dispose());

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
          const p = new THREE.Mesh(this.palletGeo, this.M.wood);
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
      let t = this.trucks[i];
      if (t && t.key !== truckKey(spec)) {
        this.world.remove(t.root);
        t = undefined;
      }
      if (!t) {
        t = buildTruck(spec, this.M, this.curtainIn, this.curtainOut, this.blob, this.tires);
        t.root.rotation.y = Math.PI / 2;
        this.trucks[i] = t;
        this.world.add(t.root);
      }
      t.spec = spec;
      this.syncPallets(t);
    });
    while (this.trucks.length > list.length) {
      const t = this.trucks.pop();
      if (t) this.world.remove(t.root);
    }
    this.placeTrucks();
    this.highlight(this.highlightId);
    this.dirty = true;
  }

  private placeTrucks() {
    this.trucks.forEach((t, i) => {
      const p = this.parking(i);
      // Rear of the box (local x = bx1) touches the dock: root.z - bx1 = p.z.
      t.home.set(p.x, 0, p.z + t.bx1);
      if (!t.drive) t.root.position.copy(t.home);
    });
  }

  private loadMat(p: YardPallet) {
    const key = `${p.itemId}|${p.color}|${p.label}`;
    let m = this.loadMats.get(key);
    if (!m) {
      const seed = [...key].reduce((a, c) => a * 31 + c.charCodeAt(0), 7);
      const mk = (map: THREE.Texture) => new THREE.MeshStandardMaterial({ map, roughness: 0.85, emissive: new THREE.Color(0x0f6e56), emissiveIntensity: 0 });
      m = { side: mk(loadFace(p.label, p.color, 3, 4, seed)), end: mk(loadFace(p.label, p.color, 2, 4, seed + 1)), top: mk(this.topTex) };
      this.loadMats.set(key, m);
    }
    return m;
  }

  private makePallet(p: YardPallet, px: number, pz: number) {
    const g = new THREE.Group();
    const base = new THREE.Mesh(this.palletGeo, this.M.wood);
    base.castShadow = true;
    base.receiveShadow = true;
    if (px < pz) base.rotation.y = Math.PI / 2;
    g.add(base);
    const h = Math.max(0.25, LOAD_H * p.fill);
    const m = this.loadMat(p);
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
    const film = new THREE.Mesh(new RoundedBoxGeometry(px - 0.02, h + 0.02, pz - 0.02, 3, 0.04), this.M.film);
    film.position.y = PALLET_H + h / 2;
    g.add(film);
    g.userData = { itemId: p.itemId, mats: [side, end] };
    g.traverse((o) => (o.userData.itemId = p.itemId));
    return g;
  }

  private syncPallets(t: TruckObj) {
    const seen = new Set<string>();
    const now = performance.now();
    let born = 0;
    t.spec.pallets.forEach((p, i) => {
      if (p.spot == null) return;
      const key = `${i}|${p.itemId}|${p.fill.toFixed(2)}|${p.color}|${p.label}`;
      seen.add(key);
      const place = spotPlace(t.spec, p.spot);
      const target = new THREE.Vector3(place.x, FLOOR, place.z);
      const cur = t.pallets.get(key);
      if (cur) {
        cur.target.copy(target);
        return;
      }
      const mesh = this.makePallet(p, place.px, place.pz);
      // Comes in through the open side, as a forklift would bring it.
      mesh.position.set(place.x, FLOOR + 1.2, place.z + t.spec.width / 2 + 2.6);
      mesh.visible = false;
      t.cargo.add(mesh);
      t.pallets.set(key, { mesh, target, born: now + (reduceMotion() ? 0 : born++ * 60) });
    });
    for (const [key, v] of t.pallets) {
      if (seen.has(key)) continue;
      t.cargo.remove(v.mesh);
      v.mesh.traverse((o) => {
        if (o instanceof THREE.Mesh && o.geometry !== this.palletGeo) o.geometry.dispose();
      });
      t.pallets.delete(key);
    }
  }

  /** A see-through pallet where the next one would go on truck `i` (null hides it). */
  showGhost(i: number | null, nextSpot?: number | null) {
    this.trucks.forEach((t) => (t.ghost.visible = false));
    if (i == null || nextSpot == null) {
      this.dirty = true;
      return;
    }
    const t = this.trucks[i];
    if (!t) return;
    const place = spotPlace(t.spec, nextSpot);
    t.ghost.scale.set(place.px - 0.02, LOAD_H + PALLET_H, place.pz - 0.02);
    t.ghost.position.set(place.x, FLOOR + (LOAD_H + PALLET_H) / 2, place.z);
    t.ghost.visible = true;
    this.dirty = true;
  }

  highlight(itemId: string | null) {
    this.highlightId = itemId;
    this.trucks.forEach((t, i) =>
      t.cargo.traverse((o) => {
        const mats = (o.userData as { mats?: THREE.MeshStandardMaterial[] }).mats;
        if (mats) for (const m of mats) m.emissiveIntensity = itemId && o.userData.itemId === itemId && i === this.active ? 0.3 : 0;
      }),
    );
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
    const cargo: THREE.Object3D[] = [];
    this.trucks.forEach((t) => t.cargo.children.forEach((c) => c !== t.ghost && c.visible && cargo.push(c)));
    const hit = this.ray.intersectObjects(cargo, true)[0];
    if (hit) {
      let o: THREE.Object3D | null = hit.object;
      while (o && !this.trucks.some((t) => t.cargo === o!.parent)) o = o.parent;
      const ti = this.trucks.findIndex((t) => t.cargo === o?.parent);
      return { truck: ti, itemId: (hit.object.userData.itemId as string | undefined) ?? null };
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
    const t = this.trucks[i];
    if (!t) return null;
    const box = new THREE.Box3();
    let any = false;
    t.cargo.children.forEach((c) => {
      if (c.visible && c.userData.itemId === itemId) {
        box.expandByObject(c);
        any = true;
      }
    });
    if (!any) return null;
    return this.project(new THREE.Vector3((box.min.x + box.max.x) / 2, box.max.y, (box.min.z + box.max.z) / 2));
  }

  /* ── drive off after posting, and back in for the next shipment ── */

  driveOff(onDone: () => void) {
    if (reduceMotion() || !this.trucks.length) {
      onDone();
      return;
    }
    this.onDrive = onDone;
    const now = performance.now();
    this.trucks.forEach((t, i) => {
      t.drive = { phase: 'curtain', t0: now + i * 650 };
      t.curtain.visible = true;
    });
    this.view = 'yard';
    this.fly();
  }

  arrive() {
    const now = performance.now();
    this.trucks.forEach((t, i) => {
      t.root.visible = true;
      t.root.position.copy(t.home).add(new THREE.Vector3(0, 0, 40));
      t.curtain.visible = true;
      t.curtain.scale.x = 1;
      t.bunch.visible = false;
      t.drive = { phase: 'arrive', t0: now + i * 300 };
    });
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
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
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
    const k = 1 - Math.exp(-dt * 10);
    for (const t of this.trucks) {
      t.roof.visible = this.view !== 'top' && this.view !== 'inside';
      const sagTarget = -0.09 * Math.min(1.35, t.spec.loadRatio);
      if (Math.abs(t.sag - sagTarget) > 1e-4) {
        t.sag += (sagTarget - t.sag) * (1 - Math.exp(-dt * 5));
        t.body.position.y = t.sag;
        moving = true;
      }
      for (const v of t.pallets.values()) {
        if (now < v.born) continue;
        if (!v.mesh.visible) v.mesh.visible = true;
        if (v.mesh.position.distanceToSquared(v.target) > 1e-6) {
          v.mesh.position.lerp(v.target, reduceMotion() ? 1 : k);
          moving = true;
        }
      }
      if (t.ghost.visible) {
        (t.ghost.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.opacity = 0.2 + 0.12 * Math.sin(now / 180);
        moving = true;
      }
      const d = t.drive;
      if (d && now >= d.t0) {
        moving = true;
        const s = (now - d.t0) / 1000;
        if (d.phase === 'curtain') {
          const p = Math.min(1, s / 0.7);
          t.curtain.scale.x = Math.max(0.001, ease(p));
          t.bunch.visible = p < 0.15;
          if (p >= 1) t.drive = { phase: 'go', t0: now, from: t.root.position.z };
        } else if (d.phase === 'go') {
          const p = Math.min(1, s / 2.2);
          const z = (d.from ?? 0) + easeIn(p) * 45;
          const dz = z - t.root.position.z;
          t.root.position.z = z;
          for (const w of t.wheels) w.rotation.z -= dz / 0.49;
          if (p >= 1) {
            t.drive = null;
            t.root.visible = false;
          }
        } else if (d.phase === 'arrive') {
          const p = Math.min(1, s / 1.7);
          const z = t.home.z + 40 * (1 - ease(p));
          const dz = z - t.root.position.z;
          t.root.position.z = z;
          for (const w of t.wheels) w.rotation.z -= dz / 0.49;
          if (p >= 1) t.drive = { phase: 'open', t0: now };
        } else {
          const p = Math.min(1, s / 0.6);
          t.curtain.scale.x = Math.max(0.001, 1 - ease(p));
          t.bunch.visible = p > 0.85;
          if (p >= 1) {
            t.curtain.visible = false;
            t.drive = null;
          }
        }
      }
    }
    if (this.onDrive && this.trucks.every((t) => !t.drive)) {
      const cb = this.onDrive;
      this.onDrive = null;
      cb();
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
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        const m = o.material as THREE.Material | THREE.Material[];
        (Array.isArray(m) ? m : [m]).forEach((x) => x.dispose());
      }
    });
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
