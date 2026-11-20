import { useSyncExternalStore } from 'react';
import type { FixtureKind, RackKind } from '../model';

/*
 * The active build tool in edit mode, shared by the build bar and the modules that act on it
 * (placement ghost, zone drawing, product brush). One tiny store, no React context, so a module
 * can read it from inside a scene extension too.
 */

export interface RackPreset {
  id: string;
  name: string;
  kind: RackKind;
  bays: number;
  levels: number;
}

/** What the build bar offers under "מדפים". */
export const RACK_PRESETS: RackPreset[] = [
  { id: 'r4x3', name: 'מדף קצר', kind: 'rack', bays: 4, levels: 3 },
  { id: 'r6x4', name: 'מדף רגיל', kind: 'rack', bays: 6, levels: 4 },
  { id: 'r8x5', name: 'מדף ארוך', kind: 'rack', bays: 8, levels: 5 },
  { id: 'r10x5', name: 'מדף ארוך מאוד', kind: 'rack', bays: 10, levels: 5 },
  { id: 'f3x1', name: 'אחסון רצפה קטן', kind: 'floor', bays: 3, levels: 1 },
  { id: 'f5x2', name: 'אחסון רצפה גדול', kind: 'floor', bays: 5, levels: 2 },
];

export type BuildTool =
  | { kind: 'select' }
  | { kind: 'rack'; preset: RackPreset }
  | { kind: 'fixture'; fixture: FixtureKind }
  | { kind: 'dock' }
  | { kind: 'zone' }
  | { kind: 'brush'; itemId: string | null }
  | { kind: 'eraser' };

const SELECT: BuildTool = { kind: 'select' };
let current: BuildTool = SELECT;
const listeners = new Set<() => void>();

export const getTool = () => current;

export function setTool(t: BuildTool) {
  if (t === current) return;
  current = t;
  for (const l of listeners) l();
}

export const resetTool = () => setTool(SELECT);

export function useTool(): BuildTool {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
    () => current,
  );
}
