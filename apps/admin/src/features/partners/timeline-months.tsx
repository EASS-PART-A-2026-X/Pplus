const monthFmt = new Intl.DateTimeFormat('he-IL', { month: 'long', year: 'numeric' });

/**
 * Splits a newest-first list into month runs, keeping order. Month headings make "how busy were
 * we with them in October?" a glance, and keep the reader's place when more entries load.
 */
export function byMonth<T extends { at: string }>(entries: readonly T[]): { key: string; label: string; items: T[] }[] {
  const out: { key: string; label: string; items: T[] }[] = [];
  for (const e of entries) {
    const k = monthFmt.format(new Date(e.at));
    const last = out[out.length - 1];
    if (last && last.key === k) last.items.push(e);
    else out.push({ key: k, label: k, items: [e] });
  }
  return out;
}

/** The month heading row inside the timeline list. */
export function MonthHeading({ label, count }: { label: string; count: number }) {
  return (
    <li className="flex items-baseline justify-between gap-3 bg-mist/70 px-2 pt-3 pb-1.5" data-month="">
      <h3 className="text-[13.5px] font-semibold">{label}</h3>
      <span className="tnum text-[12.5px] text-ink-3">{count === 1 ? 'רשומה אחת' : `${count} רשומות`}</span>
    </li>
  );
}
