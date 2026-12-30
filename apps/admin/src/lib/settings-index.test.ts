import { describe, expect, it } from 'vitest';
import { matchesSettings, SETTINGS_INDEX, SETTINGS_TABS, searchSettings } from './settings-index';

describe('settings index', () => {
  it('every entry points into a real tab with a deep link to its anchor', () => {
    const tabs = new Set(SETTINGS_TABS.map((t) => t.id));
    for (const e of SETTINGS_INDEX) {
      expect(tabs.has(e.tab)).toBe(true);
      expect(e.to).toBe(`/settings/${e.tab}#${e.id}`);
      expect(e.tabLabel).toBe(SETTINGS_TABS.find((t) => t.id === e.tab)!.label);
    }
  });
  it('entry ids are unique, so deep links never collide', () => {
    const ids = SETTINGS_INDEX.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('every settings tab has at least one searchable entry except none (each tab is reachable)', () => {
    for (const t of SETTINGS_TABS) {
      expect(SETTINGS_INDEX.some((e) => e.tab === t.id)).toBe(true);
    }
  });
  it('covers every capability as a profile entry', () => {
    const caps = SETTINGS_INDEX.filter((e) => e.id.startsWith('cap-'));
    expect(caps.length).toBeGreaterThanOrEqual(10);
    expect(caps.every((e) => e.tab === 'profile')).toBe(true);
  });
});

describe('searchSettings', () => {
  it('an empty query returns everything', () => {
    expect(searchSettings('')).toHaveLength(SETTINGS_INDEX.length);
  });
  it('finds a setting by its Hebrew label', () => {
    expect(searchSettings('ברקוד').some((e) => e.id === 'cap-barcode')).toBe(true);
  });
  it('finds a setting by English keyword and by synonym', () => {
    expect(searchSettings('vat').map((e) => e.id)).toContain('rule-vat');
    expect(searchSettings('מעמ').map((e) => e.id)).toContain('rule-vat');
  });
  it('matches the label without the quote marks (ח״פ finds ח.פ.)', () => {
    expect(searchSettings('ח״פ').map((e) => e.id)).toContain('biz-tax');
    expect(searchSettings('חפ').map((e) => e.id)).toContain('biz-tax');
  });
  it('every query word must match (all words, any order)', () => {
    expect(searchSettings('negative stock').map((e) => e.id)).toEqual(['rule-negative']);
    expect(searchSettings('stock negative').map((e) => e.id)).toEqual(['rule-negative']);
    expect(searchSettings('vat negative')).toEqual([]);
  });
  it('a query with no match returns nothing', () => {
    expect(searchSettings('zzzz-no-such-setting')).toEqual([]);
  });
});

describe('matchesSettings', () => {
  it('matches on the tab name too', () => {
    const entry = SETTINGS_INDEX.find((e) => e.id === 'biz-name')!;
    expect(matchesSettings(entry, entry.tabLabel)).toBe(true);
  });
});

describe("settings nav order", () => {
  it("the balance check sits above the catalog lists, not last", () => {
    const ids = SETTINGS_TABS.map((t) => t.id);
    expect(ids.indexOf("ledger")).toBeLessThan(ids.indexOf("catalog"));
  });
});
