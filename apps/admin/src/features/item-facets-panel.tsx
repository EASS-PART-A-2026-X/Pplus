import * as P from '@radix-ui/react-popover';
import { AlertCircle, Check, CheckCheck, ChevronDown, Globe, X } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Category, ItemFacets } from '@/api/client';
import { ProductIcon } from '@/features/product-icon';
import { cx } from '@/lib/cx';
import { BANDS, optionCount, STOCKS, type Band, type FacetKey, type Facets } from '@/lib/item-facets';
import { dimsFor, iconFor, SWATCHES } from '@/lib/product-look';

/*
 * The items list's icon filters (ITM-8). Every option is a picture with the number of products it
 * would leave; options with none fade. Category is single-choice, the rest combine. Hovering an
 * option shows a small ✓ that selects all of its products at once. The options, their counts and
 * the product each is drawn by come from `GET /items/facets` (backlog IF1).
 */

type Props = {
  /** `GET /items/facets` for the search and the facets as they stand. */
  data: ItemFacets;
  facets: Facets;
  categories: readonly Category[];
  onToggle: (key: FacetKey, value: string) => void;
  /** "בחר את כולם" on an option: the products it leaves join the selection. */
  onPick?: (key: FacetKey, value: string, label: string) => void;
  /** `bar` (desktop): one row of filter chips, each opening its tiles in a popover. `sheet`: one column, for the phone's filter sheet. */
  layout?: 'bar' | 'sheet';
  /** Tools for the end of the `bar` row (columns, shortcuts), so filters and tools share one line. */
  trailing?: ReactNode;
};

/** Shelf drawings: this tall for the biggest size; the frame never exceeds 140 cm so small bags stay visible. */
const SHELF_PX = 76;

export function FacetPanel({ data, facets, categories, onToggle, onPick, layout = 'bar', trailing }: Props) {
  const sheet = layout === 'sheet';
  const count = (key: FacetKey, value: string) => optionCount(data, key, value);

  const tile = (key: FacetKey, value: string, name: string, art: ReactNode, opts: { sub?: ReactNode; className?: string; ltr?: boolean } = {}) => {
    const hits = count(key, value);
    const pressed = key === 'web' ? facets.web : key === 'category' ? facets.category === value : (facets[key] as ReadonlySet<string>).has(value);
    const off = hits === 0 && !pressed;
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
            {hits}
            <span className="sr-only">{hits === 1 ? ' מוצר' : ' מוצרים'}</span>
          </span>
        </button>
        {onPick && hits > 0 && (
          <button
            type="button"
            title={`בחר את כל ה־${hits}`}
            aria-label={`בחר את כל המוצרים: ${name}`}
            onClick={() => onPick(key, value, name)}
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
    const rep = data.category.find((o) => o.value === c.id)?.sample;
    const kind = rep ? iconFor(rep.spec, c.slug, rep.name_he) : iconFor({}, c.slug, c.name_he);
    const spec = { color: rep?.spec.color, color_hex: rep?.spec.color_hex, size_w_cm: 60, size_h_cm: 70 };
    return tile('category', c.id, c.name_he, <ProductIcon spec={spec} kind={kind} box={40} frameCm={80} sticker="none" crop={false} />);
  });

  /* sizes, to scale on one floor: only those the other facets leave (plus the chosen ones) */
  const sizes = data.size.flatMap((o) =>
    o.sample && (facets.size.has(o.value) || o.count > 0) ? [{ size: o.value, row: o.sample }] : [],
  );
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
  const bandTiles = BANDS.filter((b) => data.thickness.some((o) => o.value === b.key)).map((b) =>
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

  const colorTiles = data.color.map(({ value: name }) => {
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

  /* desktop: a toolbar of chips; every facet's tiles open in a popover, so the list starts right below it */
  const facetChip = (label: string, tiles: ReactNode[], selected: number, sub?: string) =>
    tiles.length ? (
      <P.Root key={label}>
        <P.Trigger asChild>
          <button
            type="button"
            data-facet-chip={label}
            className={cx(
              'inline-flex h-8 items-center gap-1.5 rounded-s border px-3 text-[13px] font-medium whitespace-nowrap transition-colors data-[state=open]:bg-mist',
              selected ? 'border-bag bg-bag-tint text-ink' : 'border-control bg-paper text-ink hover:bg-mist',
            )}
          >
            {label}
            {selected > 0 && (
              <span className="tnum grid min-w-5 place-items-center rounded-full bg-bag px-1 text-[12px] leading-5 text-on-accent">
                {selected}
                <span className="sr-only"> נבחרו</span>
              </span>
            )}
            <ChevronDown className="size-3.5 text-ink-2" aria-hidden />
          </button>
        </P.Trigger>
        <P.Portal>
          <P.Content
            align="start"
            sideOffset={6}
            collisionPadding={12}
            aria-label={`סינון לפי ${label}`}
            className="anim-pop z-50 max-h-[70vh] w-[min(92vw,620px)] overflow-y-auto rounded-m border border-line bg-paper p-3 shadow-float"
          >
            <div role="group" aria-label={label} className="flex flex-col gap-1">
              <div className="px-1 text-[13px] font-medium text-ink-2">
                {label}
                {sub && <span className="block text-[12px] font-normal text-ink-3">{sub}</span>}
              </div>
              <div className="flex flex-wrap items-end gap-1">{tiles}</div>
            </div>
          </P.Content>
        </P.Portal>
      </P.Root>
    ) : null;

  return (
    <div role="group" aria-label="סינון באייקונים" className="mb-3 flex flex-wrap items-center gap-2" data-facet-panel="">
      {facetChip('קטגוריה', catTiles, facets.category ? 1 : 0)}
      {facetChip('מידה', sizeTiles, facets.size.size, 'בקנה מידה')}
      {facetChip('עובי', bandTiles, facets.band.size)}
      {facetChip('צבע', colorTiles, facets.color.size)}
      {facetChip('מלאי ואתר', stockTiles, facets.stock.size + (facets.web ? 1 : 0))}
      {trailing && <div className="ms-auto flex flex-wrap items-center gap-2">{trailing}</div>}
    </div>
  );
}
