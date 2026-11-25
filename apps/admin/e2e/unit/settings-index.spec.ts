import { expect, test } from '@playwright/test';
import { isValidIsraeliId } from '@/lib/israeli-id';
import { searchSettings, SETTINGS_INDEX, SETTINGS_TABS } from '@/lib/settings-index';

test.describe('SETTINGS_INDEX (SET-3)', () => {
  test('ids are unique and every link points at a known tab and its own anchor', () => {
    const ids = SETTINGS_INDEX.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    const tabs = new Set(SETTINGS_TABS.map((t) => t.id));
    for (const e of SETTINGS_INDEX) {
      expect(tabs.has(e.tab)).toBe(true);
      expect(e.to).toBe(`/settings/${e.tab}#${e.id}`);
    }
    // Every tab can be found.
    for (const t of tabs) expect(SETTINGS_INDEX.some((e) => e.tab === t)).toBe(true);
  });

  test('search: Hebrew, English keywords, without gershayim, niqqud-insensitive', () => {
    const labels = (q: string) => searchSettings(q).map((e) => e.label);
    expect(labels('ברקוד')).toEqual(['ברקוד']);
    expect(labels('barcode')).toEqual(['ברקוד']);
    expect(labels('מעמ')).toContain('מע״מ');
    expect(labels('מע״מ')).toContain('מע״מ');
    expect(labels('סִיבַּת')).toContain('סיבת התאמה חדשה');
    expect(labels('חפ')).toContain('ח.פ. / עוסק מורשה');
    expect(searchSettings('').length).toBe(SETTINGS_INDEX.length);
    expect(searchSettings('zzzz')).toEqual([]);
  });
});

test('isValidIsraeliId', () => {
  expect(isValidIsraeliId('513456780')).toBe(true);
  expect(isValidIsraeliId('513456781')).toBe(false);
  expect(isValidIsraeliId('51-345678-0')).toBe(true);
  expect(isValidIsraeliId('abc')).toBe(false);
  expect(isValidIsraeliId('')).toBe(false);
});
