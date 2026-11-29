import { docEditorFlags } from './screens/doc-editor';
import { docListsFlags } from './screens/doc-lists';
import { itemFlags } from './screens/item';
import { itemsFlags } from './screens/items';
import { movesFlags } from './screens/moves';
import { partnersFlags } from './screens/partners';
import { settingsFlags } from './screens/settings';
import { shellFlags } from './screens/shell';
import { todayFlags } from './screens/today';
import { warehouseFlags } from './screens/warehouse';
import type { FlagDef, ScreenFlags } from './types';

/*
 * The central list. Each screen owns its own file in ./screens, so adding a flag to one screen never
 * touches another's. Order here is the drawer's order (after the current screen, which goes first).
 */
export const SCREENS = [
  shellFlags,
  todayFlags,
  warehouseFlags,
  itemsFlags,
  itemFlags,
  docListsFlags,
  docEditorFlags,
  movesFlags,
  partnersFlags,
  settingsFlags,
] as const satisfies readonly ScreenFlags[];

export type FlagId = (typeof SCREENS)[number]['flags'][number]['id'];

export const ALL_FLAGS: readonly (FlagDef & { screen: string })[] = SCREENS.flatMap((s) =>
  (s.flags as readonly FlagDef[]).map((f) => ({ ...f, screen: s.key })),
);

/** The screen a path belongs to: the longest matching route prefix wins. */
export function screenForPath(pathname: string): string | null {
  let best: { key: string; len: number } | null = null;
  for (const s of SCREENS as readonly ScreenFlags[]) {
    for (const p of s.paths) {
      const hit = p.endsWith('/') ? pathname.startsWith(p) : pathname === p || pathname.startsWith(`${p}/`);
      if (hit && (!best || p.length > best.len)) best = { key: s.key, len: p.length };
    }
  }
  return best?.key ?? null;
}

/** Ids that break the rules (duplicate, or not prefixed with their screen key). Checked by a test. */
export function registryProblems(): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of SCREENS as readonly ScreenFlags[]) {
    for (const f of s.flags) {
      if (seen.has(f.id)) out.push(`duplicate id ${f.id}`);
      seen.add(f.id);
      if (!f.id.startsWith(`${s.key}.`)) out.push(`${f.id} is not prefixed with "${s.key}."`);
    }
  }
  return out;
}
