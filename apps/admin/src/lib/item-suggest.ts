/*
 * New-item helpers (NEW-1, NEW-3): a suggested SKU and name from category + size + thickness, and
 * the live unit-ladder sentence. Pure; unit-tested in e2e/unit/item-suggest.spec.ts.
 *
 * Sizes stay the strings the user typed (trimmed, "75.0" → "75"), so no float maths happens on them.
 */

import { fmtNum, num, unitName } from './format';

/** "75", "75.5", "0.5" → as typed but canonical; anything that is not a positive number → null. */
export function cleanSize(v: string | null | undefined): string | null {
  const s = (v ?? '').trim().replace(/,/g, '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [int, frac] = s.split('.') as [string, string | undefined];
  const i = int.replace(/^0+(?=\d)/, '');
  const f = (frac ?? '').replace(/0+$/, '');
  if (/^0*$/.test(i) && !f) return null;
  return f ? `${i}.${f}` : i;
}

/** The SKU prefix most used by `skus` ("BAG-75x90-28-LD", "BAG-50x60-18" → "BAG"); else from the slug. */
export function skuPrefix(skus: readonly string[], slug?: string | null): string {
  const counts = new Map<string, number>();
  for (const s of skus) {
    const m = /^([A-Za-z]{2,8})-/.exec(s.trim());
    if (m) counts.set(m[1]!.toUpperCase(), (counts.get(m[1]!.toUpperCase()) ?? 0) + 1);
  }
  let best: string | null = null;
  let n = 0;
  for (const [k, c] of counts) if (c > n) [best, n] = [k, c];
  if (best) return best;
  const fromSlug = (slug ?? '').replace(/[^a-z]/gi, '').slice(0, 4).toUpperCase();
  return fromSlug || 'ITEM';
}

/** "שקיות אשפה" → "שקית אשפה" (the category is plural, one product is singular). */
export function singularCategory(name: string): string {
  const n = name.trim();
  if (n.startsWith('שקיות ')) return `שקית ${n.slice(6)}`;
  if (n.startsWith('גלילי ')) return `גליל ${n.slice(6)}`;
  return n;
}

export type Suggestion = { sku: string; name: string };

/**
 * The SKU and name a new item would get by the catalog's own pattern:
 * BAG-75x90-28 · "שקית אשפה 75×90 ס״מ, 28 מיקרון". Null until there is at least a width.
 */
export function suggestItem(input: {
  categoryName?: string | null;
  categorySlug?: string | null;
  /** SKUs already used in the same category (for the prefix). */
  siblingSkus?: readonly string[];
  w?: string | null;
  h?: string | null;
  micron?: string | null;
}): Suggestion | null {
  const w = cleanSize(input.w);
  const h = cleanSize(input.h);
  const mic = cleanSize(input.micron);
  if (!w) return null;
  const size = h ? `${w}x${h}` : w;
  const sku = [skuPrefix(input.siblingSkus ?? [], input.categorySlug), size, mic].filter(Boolean).join('-');
  const base = input.categoryName ? singularCategory(input.categoryName) : 'מוצר';
  const name = `${base} ${h ? `${w}×${h}` : w} ס״מ${mic ? `, ${mic} מיקרון` : ''}`;
  return { sku, name };
}

/** One level of a unit chain with its factor to the base unit. */
export type Level = { code: string; toBase: number };

/** "קרטון אחד" — Hebrew counts one with the noun's gender. */
const ONE: Record<string, string> = { unit: 'יחידה אחת', roll: 'גליל אחד', carton: 'קרטון אחד', pallet: 'משטח אחד' };

/**
 * "קרטון אחד = 10 גלילים = 250 יח׳": the biggest unit first, each smaller one as a count of it.
 * Null with fewer than two levels or a missing factor.
 */
export function ladderSentence(levels: readonly Level[]): string | null {
  if (levels.length < 2 || levels.some((l) => !(l.toBase > 0))) return null;
  const top = levels[levels.length - 1]!;
  return [...levels]
    .reverse()
    .map((l, i) => {
      if (i === 0) return ONE[l.code] ?? `1 ${unitName(l.code, 1)}`;
      const n = Math.round((top.toBase / l.toBase) * 1000) / 1000;
      return `${fmtNum(n)} ${unitName(l.code, n)}`;
    })
    .join(' = ');
}

/** Factors to base along a chain of "how many of the previous unit" strings. */
export function chainLevels(base: string, chain: readonly { uom_code: string; factor: string }[]): Level[] {
  const out: Level[] = [{ code: base, toBase: 1 }];
  for (const r of chain) {
    const prev = out[out.length - 1]!;
    out.push({ code: r.uom_code, toBase: prev.toBase * (num(r.factor) || 0) });
  }
  return out;
}
