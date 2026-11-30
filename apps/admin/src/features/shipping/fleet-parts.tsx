import type { Vehicle } from '@/api/client';
import { cx } from '@/lib/cx';
import { fmtNum } from '@/lib/format';
import { palletSpots, type VehicleKind, type VehicleSpec } from './load';

export const KIND_LABEL: Record<VehicleKind, { name: string; sub: string; payload: number; length: number; width: number; height: number }> = {
  light: { name: 'משאית קלה', sub: 'עד 3.5 טון', payload: 1200, length: 3.66, width: 1.92, height: 1.82 },
  medium: { name: 'משאית בינונית', sub: 'עד 7.5 טון', payload: 3000, length: 4.8, width: 2.36, height: 2.24 },
  heavy: { name: 'משאית כבדה', sub: 'עד 12 טון', payload: 5500, length: 6.51, width: 2.4, height: 2.24 },
};

export const toSpec = (v: Vehicle): VehicleSpec => ({
  id: v.id,
  name: v.name,
  plate: v.plate,
  kind: v.kind,
  payloadKg: Number(v.payload_kg),
  length: Number(v.cargo_length_m),
  width: Number(v.cargo_width_m),
  height: Number(v.cargo_height_m),
  driver: v.driver_name ?? null,
  active: v.is_active,
});

export const kgText = (kg: number) => `${fmtNum(Math.round(kg))} ק״ג`;
export const spotsOf = (v: VehicleSpec) => palletSpots(v.length, v.width);

/** An Israeli licence plate: yellow, black digits, the blue IL strip. */
export function Plate({ plate, size = 's', className }: { plate: string; size?: 's' | 'm'; className?: string }) {
  return (
    <span
      className={cx('inline-flex shrink-0 items-stretch overflow-hidden rounded-[4px] border-[1.5px] border-[#1b1b1b] bg-[#f6cd1d] text-[#111] shadow-[0_1px_0_rgba(0,0,0,.15)]', size === 'm' ? 'h-[30px]' : 'h-[22px]', className)}
      dir="ltr"
      aria-label={`מספר רישוי ${plate}`}
    >
      <span aria-hidden className={cx('flex flex-col items-center justify-end bg-[#1d4fb3] pb-[3px] font-bold text-white', size === 'm' ? 'w-[15px] text-[8px]' : 'w-[12px] text-[7px]')}>
        IL
      </span>
      <span className={cx('tnum grid place-items-center font-bold tracking-[.6px]', size === 'm' ? 'px-[9px] text-[17px]' : 'px-[6px] text-[13px]')}>{plate}</span>
    </span>
  );
}

const SIL: Record<VehicleKind, string> = {
  light: 'M3 13V8.5h3.5l2-2.5H13V13M13 6h11v7H13M2 13h23',
  medium: 'M2 13V6.5L4 4h4v9M8 3.5h17V13H8M1.5 13h24',
  heavy: 'M1.5 13V6.5L3.5 4H7v9M7 3h19v10H7M1 13h25.5',
};
const WHEELS: Record<VehicleKind, number[]> = { light: [7, 20], medium: [5, 21], heavy: [4.3, 19.5, 23.3] };

/** The truck's side, mirrored for right-to-left (cab on the left, the way it drives off). */
export function TruckGlyph({ kind, width = 40, className }: { kind: VehicleKind; width?: number; className?: string }) {
  return (
    <svg viewBox="0 0 27 17" width={width} height={Math.round((width * 17) / 27)} fill="none" stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" className={className} aria-hidden>
      <path d={SIL[kind]} />
      {WHEELS[kind].map((x) => (
        <circle key={x} cx={x} cy={14.5} r={1.6} />
      ))}
    </svg>
  );
}

/** A thin bar for weight or pallet spots: green, amber within 10 % of the limit, red over it. */
export function Meter({ used, limit, className, label }: { used: number; limit: number; className?: string; label: string }) {
  const pct = limit > 0 ? used / limit : used > 0 ? 2 : 0;
  const tone = pct > 1 + 1e-9 ? 'bg-danger' : pct >= 0.9 ? 'bg-signal' : 'bg-bag';
  return (
    <span
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={limit}
      aria-valuenow={Math.round(used)}
      className={cx('relative block h-1.5 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--color-ink)_10%,transparent)]', className)}
    >
      <span className={cx('absolute inset-y-0 start-0 rounded-full transition-[width,background-color] duration-300', tone)} style={{ width: `${Math.min(100, pct * 100)}%` }} />
    </span>
  );
}
