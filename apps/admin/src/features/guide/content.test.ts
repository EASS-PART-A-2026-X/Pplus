import { describe, expect, it } from 'vitest';
import { CHAPTERS, ORDER, STEPS } from './content';

/* Structural guards on the guide text: every step is reachable, uniquely identified, and has a body. */

describe('guide content', () => {
  it('has chapters with steps', () => {
    expect(CHAPTERS.length).toBeGreaterThan(0);
    for (const c of CHAPTERS) {
      expect(c.id).toBeTruthy();
      expect(c.title).toBeTruthy();
      expect(c.steps.length).toBeGreaterThan(0);
    }
  });

  it('every step id is unique, so progress and deep links never collide', () => {
    expect(new Set(ORDER).size).toBe(ORDER.length);
    expect(ORDER).toHaveLength(STEPS.length);
  });

  it('every step has a title and at least one body paragraph', () => {
    for (const s of STEPS) {
      expect(s.title.trim()).not.toBe('');
      expect(s.body.length).toBeGreaterThan(0);
      expect(s.body.every((p) => p.trim().length > 0)).toBe(true);
    }
  });

  it('each step knows its chapter', () => {
    for (const s of STEPS) {
      expect(CHAPTERS.some((c) => c.id === s.chapter.id)).toBe(true);
    }
  });

  it('keyboard hints are pairs of keys and a description', () => {
    for (const s of STEPS) {
      for (const [keys, text] of s.keys ?? []) {
        expect(keys.length).toBeGreaterThan(0);
        expect(text.trim()).not.toBe('');
      }
    }
  });

  it('a step\'s screen goes to a route, or to the first item for the item card', () => {
    for (const s of STEPS) {
      if (!s.screen) continue;
      expect(s.screen.go === 'first-item' || s.screen.go.startsWith('/')).toBe(true);
    }
  });
});
