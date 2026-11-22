import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { FIXTURE_SIZES, type FixtureKind } from '../model';

/*
 * Low-poly 3D models of the furniture kinds, in the racks' quiet style: rounded boxes in the
 * catalog colour, soft shadows, one accent per model at most. Each model is built in local
 * space, unrotated: x along the kind's width (w), z along its depth (d), y up, origin at the
 * centre of the footprint on the floor. The furniture module positions and rotates the group.
 *
 * Geometries and materials come from one `Kit`, shared by every model and disposed with it.
 */

export interface Kit {
  box: THREE.BufferGeometry;
  round: THREE.BufferGeometry;
  cyl: THREE.BufferGeometry;
  bolt: THREE.BufferGeometry;
  plane: THREE.BufferGeometry;
  edges: THREE.EdgesGeometry;
  /** Cached standard material by colour and finish. */
  mat(color: THREE.ColorRepresentation, opts?: { rough?: number; metal?: number; opacity?: number }): THREE.Material;
  /** Cached unlit material (screens, glass tints, overlays). */
  flat(color: THREE.ColorRepresentation, opacity?: number): THREE.Material;
  dispose(): void;
}

export function createKit(): Kit {
  const mats = new Map<string, THREE.Material>();
  const cached = (key: string, make: () => THREE.Material) => {
    let m = mats.get(key);
    if (!m) {
      m = make();
      mats.set(key, m);
    }
    return m;
  };
  // A lightning bolt in the XY plane, facing +z, about 1 unit tall.
  const s = new THREE.Shape();
  const pts: [number, number][] = [
    [0.12, 0.5],
    [-0.28, -0.06],
    [-0.02, -0.06],
    [-0.12, -0.5],
    [0.28, 0.08],
    [0.02, 0.08],
  ];
  s.moveTo(...pts[0]!);
  for (const p of pts.slice(1)) s.lineTo(...p);
  s.closePath();
  const box = new THREE.BoxGeometry(1, 1, 1);
  return {
    box,
    round: new RoundedBoxGeometry(1, 1, 1, 2, 0.06),
    cyl: new THREE.CylinderGeometry(0.5, 0.5, 1, 18),
    bolt: new THREE.ShapeGeometry(s),
    plane: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    edges: new THREE.EdgesGeometry(box),
    mat(color, opts = {}) {
      const c = new THREE.Color(color);
      const op = opts.opacity ?? 1;
      return cached(`std:${c.getHexString()}:${opts.rough ?? 0.8}:${opts.metal ?? 0}:${op}`, () =>
        new THREE.MeshStandardMaterial({
          color: c,
          roughness: opts.rough ?? 0.8,
          metalness: opts.metal ?? 0,
          transparent: op < 1,
          opacity: op,
          depthWrite: op === 1,
        }),
      );
    },
    flat(color, opacity = 1) {
      const c = new THREE.Color(color);
      return cached(`flat:${c.getHexString()}:${opacity}`, () =>
        new THREE.MeshBasicMaterial({ color: c, transparent: opacity < 1, opacity, depthWrite: opacity === 1, side: THREE.DoubleSide }),
      );
    },
    dispose() {
      for (const g of [this.box, this.round, this.cyl, this.bolt, this.plane, this.edges]) g.dispose();
      mats.forEach((m) => m.dispose());
      mats.clear();
    },
  };
}

const STEEL = 0x8c969e;
const DARK = 0x2c3843;
const KRAFT = 0xc9a47c;
const YELLOW = 0xe2b322;

const shade = (color: THREE.ColorRepresentation, l: number) => new THREE.Color(color).offsetHSL(0, 0, l);

/** Adds a part sized [w, h, d] whose bottom sits at y (not its centre). */
function part(
  g: THREE.Group,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  [w, h, d]: [number, number, number],
  [x, y, z]: [number, number, number],
  shadow = true,
) {
  const m = new THREE.Mesh(geo, mat);
  m.scale.set(w, h, d);
  m.position.set(x, y + h / 2, z);
  m.castShadow = shadow;
  m.receiveShadow = true;
  g.add(m);
  return m;
}

/** A low-walled room open at the top, door gap in the front (+z) wall near its right end. */
function room(g: THREE.Group, k: Kit, kind: FixtureKind, color: string) {
  const { w: W, d: D, h: H } = FIXTURE_SIZES[kind];
  const t = 0.12;
  const wall = k.mat(color, { rough: 0.9 });
  const edge = k.mat(shade(color, -0.18), { rough: 0.7 });
  const door = 0.9;
  const gapEnd = W / 2 - 0.35;
  const gapStart = gapEnd - door;
  // Floor inside, a shade darker than the hall so the room reads from above.
  part(g, k.box, k.mat(shade(color, -0.06), { rough: 1 }), [W - 0.02, 0.02, D - 0.02], [0, 0, 0], false);
  part(g, k.round, wall, [W, H, t], [0, 0, -D / 2 + t / 2]);
  part(g, k.round, wall, [t, H, D], [-W / 2 + t / 2, 0, 0]);
  part(g, k.round, wall, [t, H, D], [W / 2 - t / 2, 0, 0]);
  const leftLen = gapStart + W / 2;
  part(g, k.round, wall, [leftLen, H, t], [-W / 2 + leftLen / 2, 0, D / 2 - t / 2]);
  const rightLen = W / 2 - gapEnd;
  part(g, k.round, wall, [rightLen, H, t], [gapEnd + rightLen / 2, 0, D / 2 - t / 2]);
  part(g, k.box, wall, [door, H - 2.1, t], [(gapStart + gapEnd) / 2, 2.1, D / 2 - t / 2]);
  // Flat roof edge: a slightly wider coping along every wall top.
  const c = 0.17;
  const y = H - 0.01;
  part(g, k.box, edge, [W + 0.04, 0.07, c], [0, y, -D / 2 + t / 2]);
  part(g, k.box, edge, [W + 0.04, 0.07, c], [0, y, D / 2 - t / 2]);
  part(g, k.box, edge, [c, 0.07, D], [-W / 2 + t / 2, y, 0]);
  part(g, k.box, edge, [c, 0.07, D], [W / 2 - t / 2, y, 0]);

  if (kind === 'office') {
    // Window band on the back wall, a desk with a screen and a chair.
    part(g, k.box, k.mat(0x9fb8c8, { rough: 0.2, metal: 0.1, opacity: 0.85 }), [W - 1, 0.9, 0.02], [0, 1.05, -D / 2 - 0.005], false);
    const wood = k.mat(0xb89a74, { rough: 0.7 });
    part(g, k.round, wood, [1.5, 0.05, 0.75], [-0.6, 0.72, -D / 2 + 0.6]);
    for (const sx of [-1, 1]) part(g, k.box, k.mat(DARK), [0.05, 0.72, 0.6], [-0.6 + sx * 0.68, 0, -D / 2 + 0.6]);
    part(g, k.round, k.mat(DARK, { rough: 0.4 }), [0.55, 0.34, 0.04], [-0.6, 0.8, -D / 2 + 0.4]);
    part(g, k.round, k.mat(0x4a5660), [0.5, 0.45, 0.5], [-0.6, 0, -D / 2 + 1.35]);
    part(g, k.round, k.mat(0x4a5660), [0.5, 0.45, 0.08], [-0.6, 0.45, -D / 2 + 1.58]);
    part(g, k.round, k.mat(0xa7b0b6), [0.5, 1.8, 0.45], [W / 2 - 0.45, 0, -D / 2 + 0.4]);
  } else if (kind === 'kitchen') {
    const top = k.mat(0x4a5660, { rough: 0.5 });
    part(g, k.round, k.mat(0xf3f1ec), [W - 1.1, 0.88, 0.6], [-0.4, 0, -D / 2 + 0.42]);
    part(g, k.box, top, [W - 1.05, 0.04, 0.64], [-0.4, 0.88, -D / 2 + 0.42]);
    part(g, k.round, k.mat(0xe9eef0, { rough: 0.4 }), [0.7, 1.8, 0.65], [W / 2 - 0.5, 0, -D / 2 + 0.45]);
    part(g, k.cyl, k.mat(0xb89a74, { rough: 0.7 }), [0.8, 0.04, 0.8], [-0.3, 0.72, 0.35]);
    part(g, k.cyl, k.mat(DARK), [0.08, 0.72, 0.08], [-0.3, 0, 0.35]);
  } else {
    // Restroom: two stalls along the back wall and a sink by the door.
    const panel = k.mat(0xc7d3cf, { rough: 0.6 });
    for (const x of [-W / 2 + 0.95, -W / 2 + 1.8]) part(g, k.box, panel, [0.04, 1.9, 1.1], [x, 0.1, -D / 2 + 0.6]);
    for (const x of [-W / 2 + 0.55, -W / 2 + 1.4]) part(g, k.round, k.mat(0xffffff, { rough: 0.3 }), [0.38, 0.42, 0.5], [x, 0, -D / 2 + 0.38]);
    part(g, k.round, k.mat(0xffffff, { rough: 0.3 }), [0.5, 0.15, 0.4], [W / 2 - 0.4, 0.78, -D / 2 + 0.35]);
  }
}

/** Builds the model of one kind in local space (see the file comment). */
export function buildModel(kind: FixtureKind, color: string, k: Kit): THREE.Group {
  const g = new THREE.Group();
  const { w: W, d: D, h: H } = FIXTURE_SIZES[kind];
  switch (kind) {
    case 'office':
    case 'kitchen':
    case 'restroom':
      room(g, k, kind, color);
      break;
    case 'packing': {
      const wood = k.mat(color, { rough: 0.7 });
      const steel = k.mat(STEEL, { rough: 0.5, metal: 0.4 });
      part(g, k.round, wood, [W, 0.05, D], [0, 0.85, 0]);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) part(g, k.box, steel, [0.05, 0.85, 0.05], [sx * (W / 2 - 0.08), 0, sz * (D / 2 - 0.08)]);
      part(g, k.box, steel, [W - 0.12, 0.03, D - 0.12], [0, 0.22, 0]);
      const kraft = k.mat(KRAFT, { rough: 0.9 });
      part(g, k.round, kraft, [0.55, 0.36, 0.42], [-0.5, 0.9, -0.12]);
      part(g, k.round, k.mat(shade(KRAFT, -0.04), { rough: 0.9 }), [0.42, 0.28, 0.34], [-0.48, 1.26, -0.1]);
      part(g, k.round, kraft, [0.36, 0.24, 0.3], [0.25, 0.9, 0.1]);
      // A roll of stretch film on the shelf below.
      const roll = part(g, k.cyl, k.mat(0xd9e4ea, { rough: 0.3, opacity: 0.9 }), [0.2, 0.5, 0.2], [0.45, 0.25, 0]);
      roll.rotation.z = Math.PI / 2;
      roll.position.y = 0.35;
      break;
    }
    case 'charging': {
      // Floor bay with a yellow border, a blue charger cabinet at the back with a bolt plate.
      part(g, k.box, k.mat(0xc9d3cf, { rough: 1 }), [W, 0.015, D], [0, 0, 0], false);
      const y = k.mat(YELLOW, { rough: 0.8 });
      part(g, k.box, y, [W, 0.02, 0.08], [0, 0, D / 2 - 0.04], false);
      part(g, k.box, y, [W, 0.02, 0.08], [0, 0, -D / 2 + 0.04], false);
      part(g, k.box, y, [0.08, 0.02, D], [W / 2 - 0.04, 0, 0], false);
      part(g, k.box, y, [0.08, 0.02, D], [-W / 2 + 0.04, 0, 0], false);
      const cz = -D / 2 + 0.33;
      part(g, k.round, k.mat(color, { rough: 0.55, metal: 0.15 }), [0.9, H, 0.45], [0, 0, cz]);
      part(g, k.round, k.mat(shade(color, -0.12)), [0.96, 0.06, 0.5], [0, H, cz]);
      part(g, k.round, k.mat(YELLOW, { rough: 0.6 }), [0.36, 0.36, 0.03], [0, 1.0, cz + 0.235]);
      const bolt = new THREE.Mesh(k.bolt, k.flat(DARK));
      bolt.scale.setScalar(0.27);
      bolt.position.set(0, 1.18, cz + 0.252);
      g.add(bolt);
      part(g, k.box, k.flat(0x34c48b), [0.08, 0.04, 0.02], [0.3, 1.42, cz + 0.23], false);
      // Cable down to the floor and towards the bay.
      part(g, k.box, k.mat(DARK), [0.04, 0.6, 0.04], [0.32, 0.25, cz + 0.25], false);
      part(g, k.box, k.mat(DARK), [0.04, 0.03, 0.6], [0.32, 0.02, cz + 0.55], false);
      break;
    }
    case 'pillar': {
      part(g, k.round, k.mat(color, { rough: 0.95 }), [W - 0.05, H, D - 0.05], [0, 0, 0]);
      // Yellow impact guard with black bands, as on real warehouse columns.
      part(g, k.round, k.mat(YELLOW, { rough: 0.6 }), [W + 0.08, 1.0, D + 0.08], [0, 0, 0]);
      for (const y of [0.3, 0.65]) part(g, k.box, k.mat(0x222a30), [W + 0.1, 0.09, D + 0.1], [0, y, 0], false);
      break;
    }
    case 'stairs': {
      const n = 10;
      const rise = H / n;
      const run = D / n;
      const step = k.mat(color, { rough: 0.85 });
      const nose = k.mat(YELLOW, { rough: 0.7 });
      for (let i = 0; i < n; i++) {
        const z = D / 2 - (i + 0.5) * run;
        part(g, k.box, step, [W - 0.1, (i + 1) * rise, run], [0, 0, z]);
        part(g, k.box, nose, [W - 0.1, 0.012, 0.05], [0, (i + 1) * rise, z + run / 2 - 0.03], false);
      }
      const rail = k.mat(DARK, { rough: 0.5, metal: 0.3 });
      const len = Math.hypot(D, H);
      for (const sx of [-1, 1]) {
        const x = sx * (W / 2 - 0.03);
        const r = part(g, k.box, rail, [0.05, 0.05, len], [x, 0, 0], false);
        r.position.y = H / 2 + 0.9;
        r.rotation.x = Math.atan2(H, D);
        part(g, k.box, rail, [0.04, 0.9, 0.04], [x, rise, D / 2 - run / 2], false);
        part(g, k.box, rail, [0.04, 0.9, 0.04], [x, H, -D / 2 + run / 2], false);
      }
      break;
    }
    case 'scale': {
      const steel = k.mat(color, { rough: 0.45, metal: 0.5 });
      part(g, k.round, steel, [W, 0.08, D], [0, 0, 0]);
      part(g, k.box, k.mat(shade(color, -0.15), { rough: 0.5, metal: 0.4 }), [W - 0.2, 0.004, D - 0.2], [0, 0.08, 0], false);
      // Display post at a corner.
      const px = W / 2 + 0.12;
      const pz = -D / 2 + 0.1;
      part(g, k.cyl, k.mat(DARK, { rough: 0.5, metal: 0.3 }), [0.05, 1.05, 0.05], [px, 0, pz]);
      part(g, k.cyl, k.mat(DARK), [0.24, 0.03, 0.24], [px, 0, pz]);
      part(g, k.round, k.mat(0x3a4650, { rough: 0.5 }), [0.34, 0.22, 0.08], [px, 1.05, pz]);
      part(g, k.box, k.flat(0x9fe3c4), [0.26, 0.09, 0.01], [px, 1.14, pz + 0.042], false);
      break;
    }
    case 'recycling': {
      const colors = [color, '#3B6FB6', '#7C868D'];
      const bw = (W - 0.12) / 3;
      colors.forEach((c, i) => {
        const x = -W / 2 + 0.03 + bw / 2 + i * (bw + 0.03);
        part(g, k.round, k.mat(c, { rough: 0.7 }), [bw, 1.02, D - 0.15], [x, 0, 0.03]);
        part(g, k.round, k.mat(shade(c, -0.1), { rough: 0.6 }), [bw + 0.03, 0.07, D - 0.08], [x, 1.02, 0.02]);
        part(g, k.box, k.flat(0xffffff, 0.9), [bw * 0.45, 0.12, 0.005], [x, 0.6, D / 2 - 0.045], false);
      });
      break;
    }
    case 'fire': {
      const red = k.mat(color, { rough: 0.5 });
      // A wall cabinet on a short stand at the back, extinguisher on the floor in front.
      part(g, k.box, k.mat(DARK), [0.06, 0.55, 0.06], [0, 0, -0.12]);
      part(g, k.round, red, [0.4, 0.62, 0.2], [0, 0.55, -0.1]);
      part(g, k.box, k.mat(0xe9eef0, { rough: 0.2, opacity: 0.75 }), [0.28, 0.38, 0.01], [0, 0.68, 0.006], false);
      part(g, k.cyl, red, [0.17, 0.48, 0.17], [0.11, 0, 0.12]);
      part(g, k.cyl, k.mat(0x222a30), [0.06, 0.08, 0.06], [0.11, 0.48, 0.12], false);
      part(g, k.box, k.mat(0x222a30), [0.03, 0.03, 0.14], [0.11, 0.52, 0.17], false);
      part(g, k.box, k.flat(0xffffff), [0.12, 0.05, 0.005], [0.11, 0.26, 0.205], false);
      break;
    }
    case 'door': {
      const frame = k.mat(color, { rough: 0.6, metal: 0.2 });
      for (const sx of [-1, 1]) part(g, k.round, frame, [0.1, H, D], [sx * (W / 2 - 0.05), 0, 0]);
      part(g, k.round, frame, [W, 0.12, D], [0, H - 0.12, 0]);
      part(g, k.box, k.mat(YELLOW, { rough: 0.8 }), [W - 0.2, 0.012, D], [0, 0, 0], false);
      // A green exit plate above the opening.
      part(g, k.box, k.flat(0x1f8a5a), [0.42, 0.16, 0.02], [0, H + 0.02, D / 2 - 0.01], false);
      break;
    }
    case 'sign': {
      const dark = k.mat(DARK, { rough: 0.5, metal: 0.3 });
      part(g, k.cyl, dark, [0.36, 0.04, 0.36], [0, 0, 0]);
      part(g, k.cyl, k.mat(STEEL, { rough: 0.4, metal: 0.5 }), [0.06, H, 0.06], [0, 0, 0]);
      part(g, k.round, k.mat(color, { rough: 0.5 }), [1.0, 0.45, 0.05], [0, H - 0.5, 0.05]);
      for (const [y, w] of [[H - 0.25, 0.55], [H - 0.38, 0.36]] as const)
        part(g, k.box, k.flat(0xffffff), [w, 0.05, 0.005], [0, y, 0.078], false);
      for (const [y, w] of [[H - 0.25, 0.55], [H - 0.38, 0.36]] as const)
        part(g, k.box, k.flat(0xffffff), [w, 0.05, 0.005], [0, y, 0.022], false);
      break;
    }
  }
  return g;
}

/** Where a label sits above a model, in local space. */
export const labelHeight = (kind: FixtureKind) => FIXTURE_SIZES[kind].h + (kind === 'sign' ? 0.25 : 0.4);
