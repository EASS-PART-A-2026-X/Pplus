import type { Capability } from '@/api/client';
import { CAPABILITY } from '@/lib/labels';

/**
 * One sentence on what a capability switch changes (SET-1), shown under the undo toast.
 * Specific where the admin app changes visibly today; otherwise the capability's own description.
 */
const ON: Partial<Record<Capability, string>> = {
  suppliers: 'הקישור "ספקים" יופיע בתפריט הצד.',
  locations: 'מפת המחסן תישמר בשרת ותשותף בין כל המשתמשים.',
  lots: 'מעכשיו אפשר לרשום מספר אצווה ותוקף בכל קבלה.',
};

const OFF: Partial<Record<Capability, string>> = {
  suppliers: 'הקישור "ספקים" יוסתר מתפריט הצד; הספקים עצמם נשמרים.',
  locations: 'מפת המחסן תישמר במכשיר הזה בלבד עד שמדליקים שוב.',
};

export function capabilityEffect(c: Capability, on: boolean): string {
  const specific = (on ? ON : OFF)[c];
  if (specific) return specific;
  return on ? `מעכשיו: ${CAPABILITY[c].text}` : `"${CAPABILITY[c].name}" תוסתר מהמסכים עד שמדליקים שוב.`;
}

/** Capabilities that need `c`, whether they are on or not. */
export const neededBy = (c: Capability): Capability[] =>
  (Object.keys(CAPABILITY) as Capability[]).filter((d) => CAPABILITY[d].needs?.includes(c));

/** Capabilities that need `c` and are on: turning `c` off leaves them without their base. */
export function dependents(c: Capability, active: ReadonlySet<Capability>): Capability[] {
  return neededBy(c).filter((d) => active.has(d));
}
