import { AlertCircle, Check, CheckCheck, Globe, X } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Category, Item } from '@/api/client';
import { ProductIcon } from '@/features/product-icon';
import { cx } from '@/lib/cx';
import {
  BANDS,
  colorsOf,
  optionRows,
  sizesOf,
  STOCKS,
  type Band,
  type FacetKey,
  type Facets,
  type Facts,
} from '@/lib/item-facets';
import { dimsFor, iconFor, SWATCHES } from '@/lib/product-look';

/*
 * The items list's icon filters (ITM-8). Every option is a picture with the number of products it
 * would leave; options with none fade. Category is single-choice, the rest combine. Hovering an
 * option shows a small ✓ that selects all of its products at once.
 */

export type FacetRow = { row: Item; facts: Facts };

type Props = {
  /** The searched list, before any facet. */
  rows: readonly FacetRow[];
  facets: Facets;
  categories: readonly Category[];
  onToggle: (key: FacetKey, value: string) => void;
  /** "בחר את כולם" on an option: these rows join the selection. */
  onPick?: (rows: Item[], label: string) => void;
  /** `sheet`: one column, for the phone's filter sheet. */
  layout?: 'panel' | 'sheet';
};

/** Shelf drawings: this tall for the biggest size; the frame never exceeds 140 cm so small bags stay visible. */
const SHELF_PX = 76;

export function FacetPanel({ rows, facets, categories, onToggle, onPick, layout = 'panel' }: Props) {
  const sheet = layout === 'sheet';
  const count = (key: FacetKey, value: string) => optionRows(rows, facets, key, value);

  const tile = (key: FacetKey, value: string, name: string, art: ReactNode, opts: { sub?: ReactNode; className?: string; ltr?: boolean } = {}) => {
    const hits = count(key, value);
    const pressed = key === 'web' ? facets.web : key === 'category' ? facets.category === value : (facets[key] as ReadonlySet<string>).has(value);
    const off = hits.length === 0 && !pressed;
    return (
      <div key={`${key}:${value}`} className="group/tile relative shrink-0">
        <button
          type="button"
          aria-pressed={pressed}
          disabled={off}
          onClick={() => onToggle(key, value)}
          data-facet={key}
          className={cx(
            'flex min-w-[68px] flex-col items-center justify-end gap-1 rounded-m border-[1.5px] px-2 pt-2 pb-1.5 transition-colors',
            pressed ? 'border-bag bg-bag-tint' : 'border-transparent hover:bg-mist',
            off && 'cursor-default opacity-35 hover:bg-transparent',
            opts.className,
          )}
        >
          <span aria-hidden className="grid place-items-end">
            {art}
          </span>
          <span className={cx('text-[13px] leading-tight whitespace-nowrap text-ink', opts.ltr && 'ltr tnum font-semibold')}>
            {name}
            {opts.sub}
          </span>
          <span className={cx('tnum text-[12px] leading-none', pressed ? 'font-semibold text-bag' : 'text-ink-3')}>
            {hits.length}
            <span className="sr-only">{hits.length === 1 ? ' מוצר' : ' מוצרים'}</span>
          </span>
        </button>
        {onPick && hits.length > 0 && (
          <button
            type="button"
            title={`בחר את כל ה־${hits.length}`}
            aria-label={`בחר את כל המוצרים: ${name}`}
            onClick={() => onPick(hits, name)}
            className="absolute start-1 top-1 grid size-6 place-items-center rounded-s border border-line bg-paper text-ink-2 opacity-0 transition-opacity group-hover/tile:opacity-100 hover:border-bag hover:bg-bag hover:text-on-accent focus-visible:opacity-100 [@media(hover:none)]:hidden"
          >
            <CheckCheck className="size-3.5" aria-hidden />
          </button>
        )}
      </div>
    );
  };

  /* categories, drawn by the kind of product they hold */
  const catTiles = categories.map((c) => {
    const rep = rows.find((r) => r.facts.category === c.id);
    const kind = rep?.facts.kind ?? iconFor({}, c.slug, c.name_he);
    const spec = { color: rep?.row.spec.color, color_hex: rep?.row.spec.color_hex, size_w_cm: 60, size_h_cm: 70 };
    return tile('category', c.id, c.name_he, <ProductIcon spec={spec} kind={kind} box={40} frameCm={80} sticker="none" crop={false} />);
  });

  /* sizes, to scale on one floor: only those the other facets leave (plus the chosen ones) */
  const sizes = sizesOf(rows.filter((r) => r.facts.size && (facets.size.has(r.facts.size) || count('size', r.facts.size).length > 0)));
  const frame = Math.min(
    140,
    Math.max(100, ...sizes.map((s) => dimsFor(s.row.spec, iconFor(s.row.spec, null, s.row.name_he)).h)),
  );
  const sizeTiles = sizes.map((s) =>
    tile(
      'size',
      s.size,
      s.size,
      <ProductIcon spec={s.row.spec} name={s.row.name_he} box={SHELF_PX} frameCm={frame} sticker="none" crop={false} />,
      { className: 'min-w-[60px]', ltr: true },
    ),
  );

  const stockIcon = { out: X, low: AlertCircle, ok: Check } as const;
  const stockTone = { out: 'bg-danger-tint text-danger', low: 'bg-signal-tint text-signal', ok: 'bg-bag-tint text-bag' } as const;
  const stockTiles = [
    ...STOCKS.map((s) => {
      const Icon = stockIcon[s.key];
      return tile(
        'stock',
        s.key,
        s.label,
        <span className={cx('grid size-8 place-items-center rounded-full', stockTone[s.key])}>
          <Icon className="size-4" />
        </span>,
      );
    }),
    tile(
      'web',
      '1',
      'באתר',
      <span className="grid size-8 place-items-center rounded-full bg-mist text-ink-2">
        <Globe className="size-4" />
      </span>,
    ),
  ];

  const bars: Record<Band, number[]> = { thin: [4, 6, 8], mid: [8, 12, 16], thick: [14, 22, 30] };
  const bandTiles = BANDS.filter((b) => rows.some((r) => r.facts.band === b.key)).map((b) =>
    tile(
      'band',
      b.key,
      b.label,
      <span className="flex h-8 items-end gap-[3px]">
        {bars[b.key].map((h, i) => (
          <span key={i} className="w-[7px] rounded-[2px] bg-current text-ink-2" style={{ height: h }} />
        ))}
      </span>,
      { sub: <span className="block text-[11.5px] text-ink-3"><span className="sr-only"> </span>{b.range}</span> },
    ),
  );

  const colorTiles = colorsOf(rows, SWATCHES.map((s) => s.name)).map((name) => {
    const hex = SWATCHES.find((s) => s.name === name)?.hex;
    return tile(
      'color',
      name,
      name,
      <span
        className="block size-7 rounded-full border border-ink/25"
        style={
          hex ? { background: hex } : { background: 'repeating-linear-gradient(45deg,#d3e2ec 0 4px,#eef5fa 4px 8px)' }
        }
      />,
    );
  });

  const group = (label: string, tiles: ReactNode[], extra: { sub?: string; scroll?: boolean; className?: string } = {}) =>
    tiles.length ? (
      <div
        role="group"
        aria-label={label}
        className={cx(sheet ? 'flex flex-col gap-1' : 'grid grid-cols-[96px_minmax(0,1fr)]', extra.className)}
      >
        <div className={cx('text-[13px] font-medium text-ink-2', sheet ? '' : 'bg-mist px-4 pt-3')}>
          {label}
          {extra.sub && <span className="block text-[12px] font-normal text-ink-3">{extra.sub}</span>}
        </div>
        <div
          className={cx(
            'flex items-end gap-1',
            sheet ? 'overflow-x-auto pb-1' : 'px-2 py-2',
            extra.scroll ? 'overflow-x-auto [scrollbar-width:thin]' : 'flex-wrap',
          )}
        >
          {tiles}
        </div>
      </div>
    ) : null;

  const small = (label: string, tiles: ReactNode[]) =>
    tiles.length ? (
      <div role="group" aria-label={label} className={cx('flex min-w-0 flex-col', !sheet && 'px-2 pt-3 pb-2')}>
        <div className={cx('text-[13px] font-medium text-ink-2', !sheet && 'px-2')}>{label}</div>
        <div className="flex items-end gap-0.5 overflow-x-auto pt-1">{tiles}</div>
      </div>
    ) : null;

  if (sheet)
    return (
      <div className="flex flex-col gap-5" aria-label="סינון באייקונים">
        {small('מלאי ואתר', stockTiles)}
        {group('קטגוריה', catTiles)}
        {group('מידה', sizeTiles, { sub: 'בקנה מידה' })}
        {small('עובי', bandTiles)}
        {small('צבע', colorTiles)}
      </div>
    );

  return (
    <section aria-label="סינון באייקונים" className="mb-4 overflow-hidden rounded-l border border-line bg-paper" data-facet-panel="">
      {group('קטגוריה', catTiles)}
      {sizeTiles.length > 0 && group('מידה', sizeTiles, { sub: 'בקנה מידה', scroll: true, className: 'border-t border-line' })}
      <div className="grid border-t border-line @container md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)] md:divide-x md:divide-line rtl:md:divide-x-reverse">
        {small('מלאי ואתר', stockTiles)}
        {small('עובי', bandTiles)}
        {small('צבע', colorTiles)}
      </div>
    </section>
  );
}
