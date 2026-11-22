/*
 * How a product is drawn: which icon, which colour, and how big.
 *
 * `item.spec.icon` and `item.spec.color_hex` are optional (docs/specs/backlog.md, "Product icon"),
 * so everything here falls back: the icon from the category slug and the name, the colour from the
 * free-text Hebrew `spec.color`. Pure and unit-tested (e2e/unit/product-look.spec.ts).
 */

export type IconKind = 'drawstring' | 'handle' | 'flat' | 'roll' | 'film' | 'carton';

export const ICONS: readonly { kind: IconKind; label: string }[] = [
  { kind: 'drawstring', label: 'שקית שרוך' },
  { kind: 'handle', label: 'שקית ידיות' },
  { kind: 'flat', label: 'שקית שטוחה' },
  { kind: 'roll', label: 'גליל ניילון' },
  { kind: 'film', label: 'ניילון מתיחה' },
  { kind: 'carton', label: 'קרטון / אחר' },
];

export const isIconKind = (v: unknown): v is IconKind => typeof v === 'string' && ICONS.some((i) => i.kind === v);

/** Swatches the picker offers. `hex: null` is clear film (drawn translucent, not as a colour). */
export const SWATCHES: readonly { name: string; hex: string | null }[] = [
  { name: 'שחור', hex: '#25282c' },
  { name: 'שקוף', hex: null },
  { name: 'לבן', hex: '#f1f0ea' },
  { name: 'אפור', hex: '#8a9096' },
  { name: 'כחול', hex: '#1f5fa8' },
  { name: 'תכלת', hex: '#6fb1dc' },
  { name: 'ירוק', hex: '#3f7d2a' },
  { name: 'צהוב', hex: '#e2b42b' },
  { name: 'כתום', hex: '#d9772b' },
  { name: 'אדום', hex: '#b3332c' },
  { name: 'סגול', hex: '#6b4fa0' },
  { name: 'חום', hex: '#8a5a33' },
];

const HEX = /^#[0-9a-f]{6}$/i;
export const isHex = (v: unknown): v is string => typeof v === 'string' && HEX.test(v);

type SpecLike = Partial<Record<string, unknown>>;

/** The icon to draw: the saved one, else a guess from the category slug and the product name. */
export function iconFor(spec: SpecLike, categorySlug?: string | null, name?: string | null): IconKind {
  if (isIconKind(spec.icon)) return spec.icon;
  const n = name ?? '';
  const slug = categorySlug ?? '';
  if (/מתיחה|stretch/i.test(n)) return 'film';
  if (/nylon-roll|roll/.test(slug) || /גליל/.test(n)) return 'roll';
  if (/dog/.test(slug) || /כלב/.test(n)) return spec.size_w_cm ? 'handle' : 'carton';
  if (/trash|bag/.test(slug) || /שקית|שקיות/.test(n)) return 'drawstring';
  return 'carton';
}

export type Paint = { clear: true } | { clear: false; hex: string };

/** The colour to paint: `color_hex` wins, then a known Hebrew colour name, else a neutral grey. */
export function paintFor(spec: SpecLike): Paint {
  if (isHex(spec.color_hex)) return { clear: false, hex: spec.color_hex.toLowerCase() };
  const name = typeof spec.color === 'string' ? spec.color.trim() : '';
  if (/שקו?[ףפ]|clear|transparent/i.test(name)) return { clear: true };
  // Match the stem so "שחורה", "כחולים" or "ירוקה" find their swatch.
  const hit = SWATCHES.find((s) => s.hex && name.startsWith(s.name.slice(0, s.name.length > 3 ? 3 : 2)));
  return { clear: false, hex: hit?.hex ?? '#8a9096' };
}

/** The swatch a spec currently shows as selected, or null for a custom colour. */
export function swatchFor(spec: SpecLike): string | null {
  const p = paintFor(spec);
  if (p.clear) return 'שקוף';
  return SWATCHES.find((s) => s.hex === p.hex)?.name ?? null;
}

/** Mix a hex colour toward white (`t > 0`) or black (`t < 0`). */
export function shade(hex: string, t: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) =>
    Math.round(t >= 0 ? c + (255 - c) * t : c * (1 + t)),
  );
  return `#${ch.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

/** Relative luminance 0..1, to pick light or dark detail lines on the drawing. */
export function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** Every drawing shares this frame, so a 120×140 bag really is bigger than a 50×60 one. */
export const FRAME_CM = 200;

export interface Dims {
  /** Drawn width and height in cm (clamped to the frame); null when the product has no size. */
  w: number;
  h: number;
  sized: boolean;
  /** The sticker text: "75×90", "50" (stretch film has one dimension), or null. */
  label: string | null;
}

const cm = (v: unknown) => {
  const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};
const fmt = (n: number) => String(Math.round(n * 10) / 10);

/**
 * Drawing size in cm. Stretch film is a roll as tall as its width, about 2/5 as wide. A product
 * with no size (a dispenser, cable ties) is drawn at a nominal 40 cm and gets no numbers.
 */
export function dimsFor(spec: SpecLike, kind: IconKind): Dims {
  const w = cm(spec.size_w_cm);
  const h = cm(spec.size_h_cm);
  const clamp = (n: number) => Math.min(FRAME_CM, n);
  if (kind === 'film' && w) return { w: clamp(w) * 0.42, h: clamp(w), sized: true, label: fmt(w) };
  if (w && h) return { w: clamp(w), h: clamp(h), sized: true, label: `${fmt(w)}×${fmt(h)}` };
  if (w) return { w: clamp(w), h: clamp(w), sized: true, label: fmt(w) };
  return { w: 40, h: 34, sized: false, label: null };
}
