import carton from '@/assets/product-icons/carton.svg?raw';
import drawstring from '@/assets/product-icons/drawstring.svg?raw';
import film from '@/assets/product-icons/film.svg?raw';
import flat from '@/assets/product-icons/flat.svg?raw';
import handle from '@/assets/product-icons/handle.svg?raw';
import roll from '@/assets/product-icons/roll.svg?raw';
import { dimsFor, FRAME_CM, iconFor, luminance, paintFor, shade, type IconKind } from '@/lib/product-look';

/*
 * A product drawn to scale with its size printed on it.
 *
 * The artwork is the 64×64 icon set in src/assets/product-icons (coloured through `currentColor`;
 * shading and outlines are translucent black/white, so any colour works). Each icon's *body* — the
 * part a width × height measurement describes — is stretched to the product's size, so every
 * drawing shares one frame (`frameCm`, 200 cm by default) and a 120×140 bag is visibly bigger
 * than a 50×60 one. Extras outside the body (a drawstring loop, roll end caps, a film tail) scale
 * with it. Stroke widths are compensated so outlines stay near their designed weight at any size.
 */

type Spec = Partial<Record<string, unknown>>;
type Rect = { x: number; y: number; w: number; h: number };

interface Art {
  markup: string;
  /** The measured part, in icon units. */
  body: Rect;
  /** Everything drawn (body + extras), shadow excluded. */
  content: Rect;
  /** Where the size is printed, in icon units: centre and usable width. `w: 0` = never on the product. */
  label: { x: number; y: number; w: number };
}

/** The inner markup of an icon file: no outer <svg>, title or comments. */
function inner(svg: string) {
  return svg
    .replace(/^[\s\S]*?<svg[^>]*>/, '')
    .replace(/<\/svg>\s*$/, '')
    .replace(/<title>[\s\S]*?<\/title>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
}

// Body and content boxes measured with getBBox on the 64×64 files (shadow ellipse at y≈59 excluded).
const ART: Record<IconKind, Art> = {
  drawstring: { markup: inner(drawstring), body: { x: 13, y: 20, w: 38, h: 36.5 }, content: { x: 13, y: 6, w: 38, h: 50.5 }, label: { x: 32, y: 42, w: 32 } },
  handle: { markup: inner(handle), body: { x: 12, y: 10.5, w: 40, h: 46 }, content: { x: 12, y: 10.5, w: 40, h: 46 }, label: { x: 32, y: 42, w: 34 } },
  flat: { markup: inner(flat), body: { x: 14, y: 10, w: 36, h: 46.5 }, content: { x: 14, y: 10, w: 36, h: 46.5 }, label: { x: 32, y: 36, w: 30 } },
  roll: { markup: inner(roll), body: { x: 14, y: 9, w: 36, h: 44.5 }, content: { x: 10, y: 9, w: 44, h: 44.5 }, label: { x: 32, y: 36, w: 30 } },
  film: { markup: inner(film), body: { x: 20, y: 8.5, w: 24, h: 48.5 }, content: { x: 20, y: 7.2, w: 35.5, h: 49.6 }, label: { x: 32, y: 34, w: 20 } },
  carton: { markup: inner(carton), body: { x: 11, y: 9, w: 42, h: 47 }, content: { x: 11, y: 9, w: 42, h: 47 }, label: { x: 32, y: 32, w: 0 } },
};

/** Keep "75×90" left-to-right inside Hebrew text: LRMs make the × a left-to-right joint. */
const ltr = (t: string) => t.replace(/×/g, '‎×‎');

/** The shadow ellipse sits under the content; its bottom edge, in icon units. */
const SHADOW_BOTTOM = 61.2;

interface Props {
  spec: Spec;
  /** Overrides the saved/guessed icon (the picker's live preview). */
  kind?: IconKind;
  categorySlug?: string | null;
  name?: string | null;
  /** Rendered width of the frame in px. */
  box: number;
  frameCm?: number;
  /** `auto` prints the size on the product (or under it when it does not fit); `none` hides all text. */
  sticker?: 'auto' | 'none';
  /** Crop the empty frame above short products (default). Off keeps one ground line across list rows. */
  crop?: boolean;
  className?: string;
}

/**
 * List thumbnail (ITM-5): the icon at 32 px in the product's colour (`spec.color_hex`, else its
 * colour name) with a small size tag ("50×60") under it, for telling look-alike rows apart at a
 * glance on a warehouse screen. Shares one frame so bigger bags still read as bigger.
 */
export function ProductThumb({
  spec,
  categorySlug,
  name,
  size = 32,
  frameCm = 120,
  tag = true,
  className,
}: {
  spec: Spec;
  categorySlug?: string | null;
  name?: string | null;
  size?: number;
  frameCm?: number;
  /** Show the size tag ("50×60") under the tile. Off in a list that already prints the size in the row. */
  tag?: boolean;
  className?: string;
}) {
  const kind = iconFor(spec, categorySlug, name);
  const label = dimsFor(spec, kind).label;
  return (
    <span
      className={`inline-flex shrink-0 flex-col items-center gap-0.5 ${tag ? 'w-12' : ''} ${className ?? ''}`}
      style={tag ? undefined : { width: size }}
      data-thumb={kind}
    >
      <span className="grid place-items-end overflow-hidden rounded-s bg-mist" style={{ width: size, height: size }}>
        <ProductIcon spec={spec} kind={kind} box={size} frameCm={frameCm} sticker="none" crop={false} />
      </span>
      {tag && label && (
        <span dir="ltr" className="tnum max-w-full truncate text-[10px] leading-none tracking-tight font-medium text-ink-2" data-size-tag="">
          {label}
        </span>
      )}
    </span>
  );
}

export function ProductIcon({ spec, kind: forced, categorySlug, name, box, frameCm = FRAME_CM, sticker = 'auto', crop = true, className }: Props) {
  const kind = forced ?? iconFor(spec, categorySlug, name);
  const art = ART[kind];
  const dims = dimsFor(spec, kind);
  const paint = paintFor(spec);
  const k = box / frameCm;
  const bw = Math.max(6, Math.min(frameCm, dims.w) * k);
  const bh = Math.max(6, Math.min(frameCm, dims.h) * k);
  const sx = bw / art.body.w;
  const sy = bh / art.body.h;

  // Strokes scale with the transform; bring them back toward the designed weight.
  const g = Math.sqrt(sx * sy);
  const strokeK = Math.min(2.4, Math.max(0.55, g)) / g;
  const markup = art.markup.replace(/stroke-width="([\d.]+)"/g, (_, n: string) => `stroke-width="${(Number(n) * strokeK).toFixed(3)}"`);

  const text = sticker === 'auto';
  const label = dims.label;
  const micron = Number(spec.micron) || null;
  const contentH = (SHADOW_BOTTOM - art.content.y) * sy;
  const stage = crop ? Math.max(contentH, box * 0.45) : box;
  const height = stage + (text ? 18 : 0);

  // Centre the whole drawing; ground (shadow bottom) on the stage floor.
  const ox = (box - art.content.w * sx) / 2 - art.content.x * sx;
  const oy = stage - SHADOW_BOTTOM * sy;

  // Option 2: the size printed on the product, as large as fits its printable width.
  let fs = 0;
  if (label && text && art.label.w) {
    fs = Math.min(24, (art.label.w * sx * 0.92) / (label.length * 0.6));
    if (fs < 9 || fs * 1.2 > bh * 0.45) fs = 0;
  }
  const onBag = fs > 0;
  const ink = paint.clear ? '#1d3b52' : luminance(paint.hex) < 0.22 ? '#ffffff' : shade(paint.hex, -0.62);
  const sizePart = label ? (onBag ? 'ס״מ' : `${label} ס״מ`) : null;
  const sub = [sizePart, micron ? `${micron} מיקרון` : null].filter(Boolean).join(' · ');

  return (
    <svg
      viewBox={`0 0 ${box} ${height}`}
      width={box}
      height={height}
      overflow="visible"
      className={className}
      role="img"
      aria-label={label ? `${label} ס״מ` : 'מוצר ללא מידות'}
      data-icon={kind}
    >
      <g
        transform={`translate(${ox} ${oy}) scale(${sx} ${sy})`}
        style={{ color: paint.clear ? '#d3e2ec' : paint.hex }}
        opacity={paint.clear ? 0.85 : undefined}
        fill="none"
        strokeLinejoin="round"
        strokeLinecap="round"
        dangerouslySetInnerHTML={{ __html: markup }}
      />
      {onBag && label && (
        <text
          data-size-label=""
          x={ox + art.label.x * sx}
          y={oy + art.label.y * sy + fs * 0.35}
          textAnchor="middle"
          fontSize={fs}
          fontWeight={700}
          fill={ink}
          opacity={0.92}
          style={{ fontVariantNumeric: 'tabular-nums', fontFamily: 'inherit' }}
        >
          {ltr(label)}
        </text>
      )}
      {text && sub && (
        <text data-size-caption="" x={box / 2} y={stage + 13} textAnchor="middle" fontSize={12} fill="var(--color-ink-2)" style={{ fontFamily: 'inherit' }}>
          {ltr(sub)}
        </text>
      )}
    </svg>
  );
}
