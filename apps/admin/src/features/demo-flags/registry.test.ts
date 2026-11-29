import { beforeEach, describe, expect, it } from 'vitest';
import { ALL_FLAGS, registryProblems, screenForPath } from './registry';
import { __resetFlagCache, exportConfig, FLAGS_KEY, getFlag, resetFlags, setFlag } from './store';
import type { FlagId } from './registry';

describe('demo flag registry', () => {
  it('has unique, screen-prefixed ids', () => {
    expect(registryProblems()).toEqual([]);
  });

  it('maps routes to screens by longest prefix', () => {
    expect(screenForPath('/items')).toBe('items');
    expect(screenForPath('/items/new')).toBe('items');
    expect(screenForPath('/items/abc')).toBe('item');
    expect(screenForPath('/receipts')).toBe('doc-lists');
    expect(screenForPath('/receipts/new')).toBe('doc-editor');
    expect(screenForPath('/documents/1')).toBe('doc-editor');
    expect(screenForPath('/settings/team')).toBe('settings');
    expect(screenForPath('/nope')).toBeNull();
  });
});

describe('demo flag store', () => {
  beforeEach(() => {
    localStorage.clear();
    __resetFlagCache();
  });

  it('defaults every flag to off and round-trips through storage', () => {
    const id = ALL_FLAGS[0]?.id as FlagId | undefined;
    if (!id) return;
    expect(getFlag(id)).toBe(false);
    setFlag(id, true);
    expect(getFlag(id)).toBe(true);
    expect(JSON.parse(localStorage.getItem(FLAGS_KEY)!)).toEqual({ [id]: true });
    const out = JSON.parse(exportConfig()) as { on: { id: string }[]; flags: Record<string, boolean> };
    expect(out.on.map((f) => f.id)).toEqual([id]);
    expect(Object.keys(out.flags)).toHaveLength(ALL_FLAGS.length);
    resetFlags();
    expect(getFlag(id)).toBe(false);
    expect(localStorage.getItem(FLAGS_KEY)).toBeNull();
  });
});
