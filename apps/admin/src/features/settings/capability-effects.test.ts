import { describe, expect, it } from 'vitest';
import type { Capability } from '@/api/client';
import { CAPABILITY } from '@/lib/labels';
import { capabilityEffect, dependents } from './capability-effects';

describe('capabilityEffect', () => {
  it('uses a specific sentence where the admin app shows the change', () => {
    expect(capabilityEffect('suppliers', true)).toBe('הקישור "ספקים" יופיע בתפריט הצד.');
    expect(capabilityEffect('suppliers', false)).toBe('הקישור "ספקים" יוסתר מתפריט הצד; הספקים עצמם נשמרים.');
    expect(capabilityEffect('locations', false)).toMatch(/במכשיר הזה בלבד/);
    expect(capabilityEffect('lots', true)).toMatch(/אצווה/);
  });

  it('falls back to the capability text when switched on', () => {
    const c: Capability = 'barcode';
    expect(capabilityEffect(c, true)).toBe(`מעכשיו: ${CAPABILITY[c].text}`);
  });

  it('falls back to a hide sentence when switched off', () => {
    const c: Capability = 'barcode';
    expect(capabilityEffect(c, false)).toBe(`"${CAPABILITY[c].name}" תוסתר מהמסכים עד שמדליקים שוב.`);
  });
});

describe('dependents', () => {
  it('lists the active capabilities that need the switched-off one', () => {
    const needers = (Object.keys(CAPABILITY) as Capability[]).filter((d) => CAPABILITY[d].needs?.length);
    for (const base of needers.flatMap((d) => CAPABILITY[d].needs ?? [])) {
      const active = new Set<Capability>(Object.keys(CAPABILITY) as Capability[]);
      const found = dependents(base, active);
      expect(found.length).toBeGreaterThan(0);
      expect(found.every((d) => CAPABILITY[d].needs?.includes(base))).toBe(true);
    }
  });

  it('a capability that is switched off is not reported as a dependent', () => {
    const base = (Object.keys(CAPABILITY) as Capability[]).find((d) => CAPABILITY[d].needs?.length)!;
    const needer = (Object.keys(CAPABILITY) as Capability[]).find((d) => CAPABILITY[d].needs?.includes(CAPABILITY[base].needs![0]!))!;
    const need = CAPABILITY[needer].needs![0]!;
    expect(dependents(need, new Set())).toEqual([]);
  });

  it('no capability needs nothing', () => {
    expect(dependents('nope' as Capability, new Set(Object.keys(CAPABILITY) as Capability[]))).toEqual([]);
  });
});
