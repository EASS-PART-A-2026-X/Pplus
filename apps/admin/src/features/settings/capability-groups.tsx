import type { ReactNode } from 'react';
import type { Capability } from '@/api/client';
import { cx } from '@/lib/cx';
import { fmtNum } from '@/lib/format';
import { CAPABILITY } from '@/lib/labels';
import { neededBy } from './capability-effects';

/* Twelve switches in one flat list are hard to scan; plain groups say where a feature lives and how much is in use. */
const GROUPS: readonly { title: string; caps: readonly Capability[] }[] = [
  { title: 'מלאי ומחסן', caps: ['multi_uom', 'locations', 'lots', 'barcode', 'abc_counting'] },
  { title: 'קנייה ומכירה', caps: ['suppliers', 'reservations', 'computed_reorder', 'photo_receiving'] },
  { title: 'הרחבות', caps: ['custom_fields', 'api_webhooks', 'tenders'] },
];

/** The groups, with any capability the list above misses appended to the last one, so a new one is never lost. */
export function capabilityGroups(): { title: string; caps: Capability[] }[] {
  const all = Object.keys(CAPABILITY) as Capability[];
  const listed = new Set(GROUPS.flatMap((g) => g.caps));
  const rest = all.filter((c) => !listed.has(c));
  return GROUPS.map((g, i) => ({
    title: g.title,
    caps: [...g.caps.filter((c) => all.includes(c)), ...(i === GROUPS.length - 1 ? rest : [])],
  }));
}

export function CapabilityGroups({ active, row }: { active: ReadonlySet<Capability>; row: (c: Capability) => ReactNode }) {
  return (
    <div className="space-y-4">
      {capabilityGroups().map((g) => {
        const on = g.caps.filter((c) => active.has(c)).length;
        const hid = `capgrp-${g.caps[0] ?? g.title}`;
        return (
          <div key={g.title} role="group" aria-labelledby={hid} className="overflow-hidden rounded-m border border-line">
            {/* Each group is one card with a header band, so the list reads as three short blocks instead of one wall. */}
            <div className="flex items-baseline justify-between gap-3 border-b border-line bg-mist/50 px-4 py-2.5">
              <h3 id={hid} className="text-[14px] font-semibold text-ink">
                {g.title}
              </h3>
              <span className="tnum text-[12.5px] text-ink-2">
                {on === g.caps.length ? 'כולן פעילות' : on === 0 ? 'אף אחת לא פעילה' : `${fmtNum(on)} מתוך ${fmtNum(g.caps.length)} פעילות`}
              </span>
            </div>
            <ul className="divide-y divide-line">{g.caps.map(row)}</ul>
          </div>
        );
      })}
    </div>
  );
}

/** Names the capabilities that build on this one, so switching it off is warned before, not after in a toast. */
export function CapabilityDependents({ cap, active }: { cap: Capability; active: ReadonlySet<Capability> }) {
  const deps = neededBy(cap);
  if (!deps.length) return null;
  const atRisk = active.has(cap) && deps.some((d) => active.has(d));
  return (
    <div className={cx('mt-1.5 text-[12.5px]', atRisk ? 'text-signal' : 'text-ink-3')}>
      נדרשת עבור: {deps.map((d) => CAPABILITY[d].name).join(', ')}
      {atRisk && '. כיבוי ישאיר אותן בלי בסיס.'}
    </div>
  );
}
