/*
 * Demo flags: every change proposed by the UI/UX audit, switchable live so the owners can pick what
 * ships. Every flag defaults to OFF, and OFF is always the app as it was before the audit.
 *
 *   ADD       — OFF: nothing new renders.        ON: the new element renders.
 *   REMOVE    — OFF: the original element shows. ON: it is hidden (or replaced).
 *   UI TWEAK  — OFF: the original look.          ON: the adjusted look.
 */
export type FlagType = 'add' | 'remove' | 'tweak';

export interface FlagDef {
  /** Globally unique, prefixed with the screen key: `today.queue-grouping`. */
  readonly id: string;
  readonly title: string;
  readonly type: FlagType;
  /** One or two sentences: why this helps the person using the screen. */
  readonly why: string;
}

export interface ScreenFlags {
  /** Short key, also the id prefix. */
  readonly key: string;
  readonly name: string;
  /** Route prefixes where this screen lives; the drawer puts the current screen first. */
  readonly paths: readonly string[];
  readonly flags: readonly FlagDef[];
}

/** Keeps the literal ids (for a typed `useFlag`) while checking the shape. */
export const defineScreen = <const S extends ScreenFlags>(s: S): S => s;
