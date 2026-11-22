import { useId, type ReactNode } from 'react';
import { dimsFor, FRAME_CM, iconFor, luminance, paintFor, shade, type IconKind, type Paint } from '@/lib/product-look';

/*
 * A product drawn to scale: every drawing shares one frame (`frameCm`, 200 cm by default), so a
 * 120×140 bag is visibly bigger than a 50×60 one, and a white size sticker carries the numbers.
 *
 * The shapes follow what the products look like on the shelf: drawstring bags have a gathered hem,
 * a pull-loop and a star-sealed bottom; handle (T-shirt) bags have cut handles; nylon sheeting comes
 * on a cardboard core with the sheet hanging off it; stretch film is an upright roll on an extended
 * core. Colours come from `spec.color_hex`, else from the Hebrew `spec.color` name.
 */

type Spec = Partial<Record<string, unknown>>;

interface Props {
  spec: Spec;
  /** Overrides the saved/guessed icon (the picker's live preview). */
  kind?: IconKind;
  categorySlug?: string | null;
  name?: string | null;
  /** Rendered size of the frame in px (the drawing's square box). */
  box: number;
  frameCm?: number;
  /** `auto` puts the sticker on the product, or below it when it does not fit; `none` hides it. */
  sticker?: 'auto' | 'none';
  /** Crop the empty frame above short products (default). Off keeps one ground line across list rows. */
  crop?: boolean;
  className?: string;
}

interface Tone {
  base: string;
  dark: string;
  deep: string;
  light: string;
  line: string;
  crease: string;
  shine: string;
  opacity: number;
  clear: boolean;
}

function toneFor(p: Paint, kind: IconKind): Tone {
  if (p.clear)
    return {
      base: '#d9e7f0',
      dark: '#b4c8d6',
      deep: '#8ea5b6',
      light: '#ffffff',
      line: '#6f8596',
      crease: '#9fb3c2',
      shine: '#ffffff',
      opacity: 0.55,
      clear: true,
    };
  const hex = kind === 'carton' && p.hex === '#8a9096' ? '#c9a47c' : p.hex;
  const dark = luminance(hex) < 0.08;
  return {
    base: hex,
    dark: shade(hex, -0.3),
    deep: shade(hex, -0.55),
    light: shade(hex, dark ? 0.28 : 0.35),
    line: shade(hex, dark ? -0.6 : -0.5),
    crease: dark ? shade(hex, 0.22) : shade(hex, -0.25),
    shine: dark ? shade(hex, 0.45) : shade(hex, 0.6),
    opacity: 1,
    clear: false,
  };
}

export function ProductIcon({ spec, kind: forced, categorySlug, name, box, frameCm = FRAME_CM, sticker = 'auto', crop = true, className }: Props) {
  const uid = useId().replace(/:/g, '');
  const kind = forced ?? iconFor(spec, categorySlug, name);
  const dims = dimsFor(spec, kind);
  const t = toneFor(paintFor(spec), kind);
  const k = box / frameCm;
  const w = Math.max(6, Math.min(frameCm, dims.w) * k);
  const h = Math.max(6, Math.min(frameCm, dims.h) * k);
  const top = Math.max(4, box * 0.08); // room for the drawstring loop / film core above the body
  const micron = Number(spec.micron) || null;

  const sub = micron ? `ס״מ · ${micron}µ` : 'ס״מ';
  const label = dims.label;
  // The largest sticker (22 px down to 10 px text) that fits on the product; else it goes below.
  let fs = 22;
  while (label && fs > 10 && stickerSize(fs, label, sub).sw > w * 0.92) fs -= 1;
  const on = label ? stickerSize(fs, label, sub) : { sw: 0, sh: 0 };
  const fitsOn = !!label && on.sw <= w * 0.92 && on.sh <= h * 0.5;
  const showSticker = sticker === 'auto' && !!label && box >= 80;
  const below = showSticker && !fitsOn;
  // Same scale everywhere, but the empty sky above a short product is cropped away.
  const stage = crop ? Math.max(h, box * 0.45) : box;
  const bottom = top + stage;
  const under = label ? stickerSize(12, label, sub) : { sw: 0, sh: 0 };
  const height = bottom + (below ? under.sh + 10 : 4);
  const x = (box - w) / 2;
  const y = bottom - h;

  return (
    <svg
      viewBox={`0 0 ${box} ${height}`}
      width={box}
      height={height}
      className={className}
      role="img"
      aria-label={label ? `${label} ס״מ` : 'מוצר ללא מידות'}
      data-icon={kind}
    >
      <defs>
        <linearGradient id={`${uid}h`} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor={t.dark} />
          <stop offset="0.12" stopColor={t.base} />
          <stop offset="0.3" stopColor={t.light} />
          <stop offset="0.46" stopColor={t.base} />
          <stop offset="0.86" stopColor={t.base} />
          <stop offset="1" stopColor={t.deep} />
        </linearGradient>
        <linearGradient id={`${uid}f`} x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stopColor={t.base} />
          <stop offset="0.2" stopColor={t.light} />
          <stop offset="0.38" stopColor={t.base} />
          <stop offset="0.62" stopColor={t.dark} />
          <stop offset="0.8" stopColor={t.base} />
          <stop offset="0.92" stopColor={t.light} />
          <stop offset="1" stopColor={t.base} />
        </linearGradient>
        <linearGradient id={`${uid}v`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={t.light} />
          <stop offset="0.35" stopColor={t.base} />
          <stop offset="1" stopColor={t.deep} />
        </linearGradient>
        <linearGradient id={`${uid}c`} x1="0" x2="1">
          <stop offset="0" stopColor="#9a6c3f" />
          <stop offset="0.4" stopColor="#d4ad7f" />
          <stop offset="1" stopColor="#8d6238" />
        </linearGradient>
      </defs>
      <line x1={box * 0.04} x2={box * 0.96} y1={bottom + 0.5} y2={bottom + 0.5} stroke="var(--color-line)" strokeWidth={1} />
      {draw(kind, x, y, w, h, t, uid)}
      {showSticker && label && (
        <Sticker cx={box / 2} cy={below ? bottom + 6 + under.sh / 2 : y + h * (kind === 'roll' ? 0.62 : 0.6)} fs={below ? 12 : fs} label={label} sub={sub} />
      )}
    </svg>
  );
}

function stickerSize(fs: number, label: string, sub: string) {
  const subFs = Math.max(10, fs * 0.55);
  const sw = Math.max(label.length * fs * 0.62 + fs * 0.9, sub.length * subFs * 0.5 + subFs);
  const sh = fs * 1.25 + subFs * 1.45;
  return { sw, sh, subFs };
}

function Sticker({ cx, cy, fs, label, sub }: { cx: number; cy: number; fs: number; label: string; sub: string }) {
  const { sw, sh, subFs } = stickerSize(fs, label, sub);
  return (
    <g data-sticker="">
      <rect x={cx - sw / 2} y={cy - sh / 2} width={sw} height={sh} rx={Math.min(6, fs * 0.35)} fill="#ffffff" stroke="#b8c2c7" strokeWidth={0.8} />
      <text x={cx} y={cy - sh / 2 + fs * 1.05} textAnchor="middle" fontSize={fs} fontWeight={650} fill="#16202a" style={{ fontVariantNumeric: 'tabular-nums' }}>
        {`⁦${label}⁩`}
      </text>
      <text x={cx} y={cy + sh / 2 - subFs * 0.55} textAnchor="middle" fontSize={subFs} fill="#4a5660">
        {sub}
      </text>
    </g>
  );
}

function draw(kind: IconKind, x: number, y: number, w: number, h: number, t: Tone, uid: string): ReactNode {
  const sw = Math.max(0.7, Math.min(1.4, w / 80));
  const op = t.opacity;
  switch (kind) {
    case 'drawstring':
      return <Drawstring {...{ x, y, w, h, t, uid, sw, op }} />;
    case 'handle':
      return <Handle {...{ x, y, w, h, t, uid, sw, op }} />;
    case 'flat':
      return <Flat {...{ x, y, w, h, t, uid, sw, op }} />;
    case 'roll':
      return <Roll {...{ x, y, w, h, t, uid, sw, op }} />;
    case 'film':
      return <Film {...{ x, y, w, h, t, uid, sw, op }} />;
    default:
      return <Carton {...{ x, y, w, h, t, uid, sw, op }} />;
  }
}

type P = { x: number; y: number; w: number; h: number; t: Tone; uid: string; sw: number; op: number };

/** A bag laid flat: near-straight sides with a slight wave, softly rounded bottom corners. */
function bodyPath(x: number, y: number, w: number, h: number, top: number) {
  const r = Math.min(w * 0.05, 5);
  return `M${x},${y + top} C${x + w * 0.012},${y + h * 0.35} ${x - w * 0.014},${y + h * 0.68} ${x + w * 0.004},${y + h - r}
    Q${x + w * 0.004},${y + h} ${x + r},${y + h} Q${x + w / 2},${y + h + h * 0.006} ${x + w - r},${y + h}
    Q${x + w - w * 0.004},${y + h} ${x + w - w * 0.004},${y + h - r} C${x + w + w * 0.014},${y + h * 0.68} ${x + w - w * 0.012},${y + h * 0.35} ${x + w},${y + top} Z`;
}

/** Deterministic 0..1 noise, so a product always gets the same wrinkles. */
const rnd = (i: number) => {
  const v = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return v - Math.floor(v);
};

/** Film wrinkles: soft diagonal creases, each with a light ridge beside a darker fold. */
function Folds({ x, y, w, h, top, t, sw }: { x: number; y: number; w: number; h: number; top: number; t: Tone; sw: number }) {
  const n = Math.max(2, Math.min(7, Math.round(w / 16)));
  return (
    <g fill="none" strokeLinecap="round">
      {Array.from({ length: n }, (_, i) => {
        const a = (i + 0.3 + rnd(i) * 0.5) / n;
        const b = 0.06 + rnd(i + 11) * 0.45;
        const len = 0.22 + rnd(i + 23) * 0.35;
        const lean = (rnd(i + 37) - 0.5) * 0.22;
        const x0 = x + w * a;
        const y0 = y + top + (h - top) * b;
        const x1 = x0 + w * lean;
        const y1 = Math.min(y + h * 0.95, y0 + (h - top) * len);
        const d = `M${x0},${y0} Q${x0 + w * lean * 0.2 + w * 0.03},${(y0 + y1) / 2} ${x1},${y1}`;
        const width = sw * (1.6 + rnd(i + 51) * 2.4);
        return (
          <g key={i}>
            <path d={d} stroke={t.crease} strokeWidth={width} opacity={0.22} />
            <path d={d} transform={`translate(${width * 0.9},0)`} stroke={t.shine} strokeWidth={width * 0.55} opacity={0.2} />
          </g>
        );
      })}
    </g>
  );
}

/** Star-sealed bottom: the film is folded in before sealing, so pleats fan out from the centre. */
function StarSeal({ x, y, w, h, t, sw }: { x: number; y: number; w: number; h: number; t: Tone; sw: number }) {
  const cx = x + w / 2;
  const by = y + h - Math.max(1.5, h * 0.02);
  const spread = w * 0.42;
  const rise = Math.min(h * 0.12, w * 0.18);
  return (
    <g fill="none" stroke={t.crease} strokeWidth={sw} opacity={0.6} strokeLinecap="round">
      {[-1, -0.55, -0.2, 0.2, 0.55, 1].map((f) => (
        <path key={f} d={`M${cx + f * spread * 0.15},${by} Q${cx + f * spread * 0.55},${by - rise * 0.6} ${cx + f * spread},${by - rise * (1 - Math.abs(f) * 0.35)}`} />
      ))}
      <line x1={x + w * 0.05} x2={x + w * 0.95} y1={by} y2={by} strokeDasharray={`${Math.max(1.2, w / 50)} ${Math.max(1, w / 80)}`} />
    </g>
  );
}

function Drawstring({ x, y, w, h, t, uid, sw, op }: P) {
  const hem = Math.max(3, Math.min(h * 0.08, 14));
  const lum = luminance(t.clear ? '#ffffff' : t.base);
  const tape = t.clear ? '#e4553f' : lum < 0.2 ? '#ece8df' : shade(t.base, 0.45);
  const tapeEdge = shade(t.clear ? '#e4553f' : tape, -0.35);
  const tw = Math.max(1.2, hem * 0.42); // the draw tape is a flat ribbon, wider than a string
  const loop = Math.max(5, Math.min(h * 0.15, 24));
  const cx = x + w / 2;
  const cut = Math.max(4, w * 0.14);
  return (
    <g data-shape="drawstring">
      <path d={bodyPath(x, y, w, h, 0)} fill={`url(#${uid}f)`} fillOpacity={op} stroke={t.line} strokeWidth={sw} />
      <Folds x={x} y={y} w={w} h={h} top={hem * 1.3} t={t} sw={sw} />
      <StarSeal x={x} y={y} w={w} h={h} t={t} sw={sw} />
      {/* hem: the top is folded over the tape and sealed along a line */}
      <rect x={x + sw / 2} y={y + sw / 2} width={w - sw} height={hem} fill={t.dark} opacity={t.clear ? 0.35 : 0.45} />
      <line x1={x} x2={x + w} y1={y + hem} y2={y + hem} stroke={t.line} strokeWidth={sw * 0.8} opacity={0.7} />
      <line x1={x} x2={x + w} y1={y + hem * 0.5} y2={y + hem * 0.5} stroke={tape} strokeWidth={tw * 0.5} opacity={t.clear ? 0.5 : 0.18} />
      {/* the cut-out in the hem where the tape is pulled out */}
      <path
        d={`M${cx - cut / 2},${y} Q${cx},${y + hem * 1.5} ${cx + cut / 2},${y} Z`}
        fill={t.clear ? '#ffffff' : t.deep}
        stroke={t.line}
        strokeWidth={sw * 0.7}
      />
      <path
        d={`M${cx - cut * 0.42},${y + hem * 0.2} C${cx - cut * 0.9},${y - loop * 0.9} ${cx - cut * 0.05},${y - loop * 1.2} ${cx + cut * 0.1},${y - loop * 0.55}
           C${cx + cut * 0.25},${y - loop * 0.05} ${cx + cut * 0.55},${y - loop * 0.5} ${cx + cut * 0.42},${y + hem * 0.2}`}
        fill="none"
        stroke={tapeEdge}
        strokeWidth={tw + 0.8}
        strokeLinecap="round"
      />
      <path
        d={`M${cx - cut * 0.42},${y + hem * 0.2} C${cx - cut * 0.9},${y - loop * 0.9} ${cx - cut * 0.05},${y - loop * 1.2} ${cx + cut * 0.1},${y - loop * 0.55}
           C${cx + cut * 0.25},${y - loop * 0.05} ${cx + cut * 0.55},${y - loop * 0.5} ${cx + cut * 0.42},${y + hem * 0.2}`}
        fill="none"
        stroke={tape}
        strokeWidth={tw}
        strokeLinecap="round"
      />
    </g>
  );
}

function Handle({ x, y, w, h, t, uid, sw, op }: P) {
  const ht = Math.max(5, h * 0.24);
  const hw = w * 0.24;
  const cut = ht * 1.05;
  const slotW = hw * 0.5;
  const slotH = Math.max(1.5, ht * 0.16);
  const r = Math.min(w * 0.08, 6);
  const d = `M${x},${y + ht * 0.2} Q${x},${y} ${x + hw * 0.25},${y} L${x + hw * 0.8},${y} Q${x + hw},${y} ${x + hw},${y + ht * 0.25}
    L${x + hw},${y + ht * 0.55} C${x + hw * 1.15},${y + cut} ${x + w - hw * 1.15},${y + cut} ${x + w - hw},${y + ht * 0.55}
    L${x + w - hw},${y + ht * 0.25} Q${x + w - hw},${y} ${x + w - hw * 0.8},${y} L${x + w - hw * 0.25},${y} Q${x + w},${y} ${x + w},${y + ht * 0.2}
    C${x + w + w * 0.02},${y + h * 0.6} ${x + w},${y + h * 0.9} ${x + w - r * 0.3},${y + h - r * 0.4} Q${x + w - r},${y + h} ${x + w - r * 2},${y + h}
    L${x + r * 2},${y + h} Q${x + r},${y + h} ${x + r * 0.3},${y + h - r * 0.4} C${x},${y + h * 0.9} ${x - w * 0.02},${y + h * 0.6} ${x},${y + ht * 0.2} Z
    M${x + (hw - slotW) / 2},${y + ht * 0.3} h${slotW} a${slotH / 2},${slotH / 2} 0 0 1 0,${slotH} h${-slotW} a${slotH / 2},${slotH / 2} 0 0 1 0,${-slotH} Z
    M${x + w - hw + (hw - slotW) / 2},${y + ht * 0.3} h${slotW} a${slotH / 2},${slotH / 2} 0 0 1 0,${slotH} h${-slotW} a${slotH / 2},${slotH / 2} 0 0 1 0,${-slotH} Z`;
  return (
    <g data-shape="handle">
      <path d={d} fillRule="evenodd" fill={`url(#${uid}f)`} fillOpacity={op} stroke={t.line} strokeWidth={sw} />
      {/* side gussets show as two inner fold lines */}
      <path d={`M${x + w * 0.1},${y + ht * 0.6} L${x + w * 0.12},${y + h * 0.95} M${x + w * 0.9},${y + ht * 0.6} L${x + w * 0.88},${y + h * 0.95}`} stroke={t.crease} strokeWidth={sw} opacity={0.5} />
      <Folds x={x + w * 0.1} y={y} w={w * 0.8} h={h} top={cut} t={t} sw={sw} />
      <line x1={x + w * 0.05} x2={x + w * 0.95} y1={y + h - Math.max(1.5, h * 0.025)} y2={y + h - Math.max(1.5, h * 0.025)} stroke={t.crease} strokeWidth={sw} opacity={0.6} strokeDasharray={`${Math.max(1, w / 40)} ${Math.max(1, w / 70)}`} />
    </g>
  );
}

function Flat({ x, y, w, h, t, uid, sw, op }: P) {
  const band = Math.max(2, Math.min(h * 0.05, 8));
  return (
    <g data-shape="flat">
      <rect x={x} y={y} width={w} height={h} rx={Math.min(3, w * 0.04)} fill={`url(#${uid}f)`} fillOpacity={op} stroke={t.line} strokeWidth={sw} />
      {[y + band, y + h - band].map((by) => (
        <g key={by} stroke={t.crease} strokeWidth={sw * 0.8} opacity={0.65}>
          <line x1={x} x2={x + w} y1={by} y2={by} />
          <line x1={x} x2={x + w} y1={by + (by < y + h / 2 ? -band * 0.45 : band * 0.45)} y2={by + (by < y + h / 2 ? -band * 0.45 : band * 0.45)} strokeDasharray="1.5 1.5" />
        </g>
      ))}
      <path d={`M${x + w * 0.18},${y + band * 2} Q${x + w * 0.12},${y + h / 2} ${x + w * 0.2},${y + h - band * 2}`} fill="none" stroke={t.shine} strokeWidth={Math.max(1, w * 0.04)} opacity={0.35} strokeLinecap="round" />
      {/* a tear notch on the side */}
      <path d={`M${x + w},${y + band * 3} l${-Math.max(1.5, w * 0.03)},${band * 0.6} l${Math.max(1.5, w * 0.03)},${band * 0.6}`} fill="var(--color-paper)" stroke={t.line} strokeWidth={sw * 0.7} />
    </g>
  );
}

function Roll({ x, y, w, h, t, uid, sw, op }: P) {
  const d = Math.max(7, Math.min(h * 0.3, w * 0.22, 46));
  const ry = d / 2;
  const ex = Math.max(2.5, d * 0.24);
  const core = Math.max(1.5, ry * 0.34);
  const sheetTop = y + d * 0.82;
  return (
    <g data-shape="roll">
      {/* the sheet hangs off the front of the roll; its free end is cut a little unevenly */}
      <path
        d={`M${x + ex},${sheetTop} L${x + w - ex},${sheetTop} L${x + w - ex * 0.6},${y + h - 2} Q${x + w * 0.72},${y + h + 1.5} ${x + w / 2},${y + h - 1} Q${x + w * 0.28},${y + h - 3} ${x + ex * 0.6},${y + h - 1} Z`}
        fill={`url(#${uid}h)`}
        fillOpacity={t.clear ? 0.45 : op}
        stroke={t.line}
        strokeWidth={sw}
      />
      <Folds x={x + ex} y={y} w={w - 2 * ex} h={h} top={d} t={t} sw={sw} />
      <line x1={x + ex * 0.9} x2={x + w - ex * 0.9} y1={sheetTop + (h - d) * 0.55} y2={sheetTop + (h - d) * 0.55} stroke={t.line} strokeWidth={sw * 0.7} strokeDasharray="2 2" opacity={0.55} />
      {/* the roll: a lying cylinder, lit from above */}
      <rect x={x + ex} y={y} width={w - 2 * ex} height={d} fill={`url(#${uid}v)`} fillOpacity={t.clear ? 0.8 : 1} stroke={t.line} strokeWidth={sw} />
      {Array.from({ length: 3 }, (_, i) => (
        <line key={i} x1={x + ex} x2={x + w - ex} y1={y + (d * (i + 1)) / 4} y2={y + (d * (i + 1)) / 4} stroke={t.shine} strokeWidth={0.6} opacity={0.25} />
      ))}
      <ellipse cx={x + ex} cy={y + ry} rx={ex} ry={ry} fill={t.dark} stroke={t.line} strokeWidth={sw} />
      <ellipse cx={x + w - ex} cy={y + ry} rx={ex} ry={ry} fill={t.clear ? '#eef4f8' : t.base} stroke={t.line} strokeWidth={sw} />
      {[0.82, 0.64, 0.46].map((f) => (
        <ellipse key={f} cx={x + w - ex} cy={y + ry} rx={ex * f} ry={ry * f} fill="none" stroke={t.crease} strokeWidth={0.6} opacity={0.7} />
      ))}
      <ellipse cx={x + w - ex} cy={y + ry} rx={Math.max(1, ex * 0.36)} ry={core} fill={`url(#${uid}c)`} stroke="#6d4a29" strokeWidth={0.6} />
      <ellipse cx={x + w - ex} cy={y + ry} rx={Math.max(0.6, ex * 0.18)} ry={core * 0.5} fill="#3b2a1a" />
    </g>
  );
}

function Film({ x, y, w, h, t, uid, sw, op }: P) {
  const tube = Math.max(3, h * 0.07);
  const r = Math.max(2, Math.min(w * 0.16, h * 0.08));
  const coreW = Math.max(3, w * 0.26);
  const cx = x + w / 2;
  const fy = y + tube + r;
  const fb = y + h - tube - r;
  return (
    <g data-shape="film">
      {/* extended core: a cardboard tube a few cm longer than the film, used as the handle */}
      <rect x={cx - coreW / 2} y={y} width={coreW} height={h} rx={1} fill={`url(#${uid}c)`} stroke="#6d4a29" strokeWidth={0.7} />
      <ellipse cx={cx} cy={y + 0.5} rx={coreW / 2} ry={Math.max(0.8, r * 0.3)} fill="#3b2a1a" />
      <path d={`M${x},${fy} L${x},${fb} A${w / 2},${r} 0 0 0 ${x + w},${fb} L${x + w},${fy} Z`} fill={`url(#${uid}h)`} fillOpacity={t.clear ? 0.6 : op} stroke={t.line} strokeWidth={sw} />
      {Array.from({ length: 5 }, (_, i) => {
        const ly = fy + ((fb - fy) * (i + 1)) / 6;
        return <path key={i} d={`M${x},${ly} q${w / 2},${r * 0.8} ${w},0`} fill="none" stroke={t.shine} strokeWidth={0.7} opacity={0.35} />;
      })}
      {/* the loose tail of film peeling off one side */}
      <path d={`M${x + w},${fy + (fb - fy) * 0.15} Q${x + w + w * 0.22},${fy + (fb - fy) * 0.5} ${x + w + w * 0.08},${fb}`} fill="none" stroke={t.line} strokeWidth={sw * 0.8} opacity={0.6} />
      <ellipse cx={cx} cy={fy} rx={w / 2} ry={r} fill={t.clear ? '#f2f7fa' : t.light} stroke={t.line} strokeWidth={sw} />
      {[0.8, 0.6].map((f) => (
        <ellipse key={f} cx={cx} cy={fy} rx={(w / 2) * f} ry={r * f} fill="none" stroke={t.crease} strokeWidth={0.6} opacity={0.7} />
      ))}
      <ellipse cx={cx} cy={fy} rx={coreW / 2} ry={Math.max(0.8, r * 0.3)} fill={`url(#${uid}c)`} stroke="#6d4a29" strokeWidth={0.6} />
    </g>
  );
}

function Carton({ x, y, w, h, t, uid, sw }: P) {
  const lid = Math.max(3, h * 0.2);
  const depth = Math.min(w * 0.18, h * 0.2);
  const tape = Math.max(2, w * 0.14);
  return (
    <g data-shape="carton">
      <path d={`M${x},${y + lid} L${x + depth},${y + lid - depth * 0.8} L${x + w},${y + lid - depth * 0.8} L${x + w - depth},${y + lid} Z`} fill={t.light} stroke={t.line} strokeWidth={sw} />
      <rect x={x} y={y + lid} width={w - depth} height={h - lid} fill={`url(#${uid}v)`} stroke={t.line} strokeWidth={sw} />
      <path d={`M${x + w - depth},${y + lid} L${x + w},${y + lid - depth * 0.8} L${x + w},${y + h - depth * 0.8} L${x + w - depth},${y + h} Z`} fill={t.dark} stroke={t.line} strokeWidth={sw} />
      <rect x={x + (w - depth) / 2 - tape / 2} y={y + lid} width={tape} height={(h - lid) * 0.35} fill="#e9d3b4" opacity={0.85} />
      <path d={`M${x + (w - depth) / 2 - tape / 2 + depth * 0.5},${y + lid - depth * 0.4} h${tape}`} stroke="#e9d3b4" strokeWidth={depth * 0.6} opacity={0.85} />
      <line x1={x + depth / 2 + (w - depth) / 2} x2={x + depth / 2 + (w - depth) / 2} y1={y + lid - depth * 0.4} y2={y + lid} stroke={t.line} strokeWidth={0.5} opacity={0.5} />
    </g>
  );
}
