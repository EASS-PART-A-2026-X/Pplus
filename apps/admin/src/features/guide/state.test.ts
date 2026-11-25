import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  initialState,
  progress,
  readStored,
  reduce,
  sanitize,
  STORAGE_KEY,
  writeStored,
  type GuideState,
} from './state';

const ORDER = ['a', 'b', 'c'];
const base = (over: Partial<GuideState> = {}): GuideState => ({ ...initialState, ...over });

describe('guide transitions', () => {
  it('start opens the first step, or the named one, and un-hides the guide', () => {
    expect(reduce(ORDER, base({ hidden: true }), { type: 'start' })).toMatchObject({ status: 'running', stepId: 'a', hidden: false, seen: ['a'] });
    expect(reduce(ORDER, base(), { type: 'start', stepId: 'c' })).toMatchObject({ stepId: 'c' });
    expect(reduce(ORDER, base(), { type: 'start', stepId: 'nope' })).toMatchObject({ stepId: 'a' });
  });

  it('start on an empty guide changes nothing', () => {
    const s = base();
    expect(reduce([], s, { type: 'start' })).toBe(s);
  });

  it('goto moves to a known step and ignores unknown ones', () => {
    expect(reduce(ORDER, base(), { type: 'goto', stepId: 'b' })).toMatchObject({ stepId: 'b', status: 'running' });
    const s = base({ stepId: 'a' });
    expect(reduce(ORDER, s, { type: 'goto', stepId: 'zzz' })).toBe(s);
  });

  it('next walks forward and finishes after the last step', () => {
    expect(reduce(ORDER, base({ stepId: 'a', status: 'running' }), { type: 'next' }).stepId).toBe('b');
    const last = reduce(ORDER, base({ stepId: 'c', status: 'running' }), { type: 'next' });
    expect(last.status).toBe('done');
    expect(last.stepId).toBe('c');
  });

  it('next with no current step starts at the first', () => {
    expect(reduce(ORDER, base(), { type: 'next' }).stepId).toBe('a');
    expect(reduce([], base(), { type: 'next' }).stepId).toBeNull();
  });

  it('prev walks back and stops at the first step', () => {
    expect(reduce(ORDER, base({ stepId: 'c' }), { type: 'prev' }).stepId).toBe('b');
    expect(reduce(ORDER, base({ stepId: 'a' }), { type: 'prev' }).stepId).toBe('a');
  });

  it('pausing an invitation keeps it findable at the first step', () => {
    expect(reduce(ORDER, base(), { type: 'pause' })).toMatchObject({ status: 'paused', stepId: 'a' });
    expect(reduce(ORDER, base({ stepId: 'b', status: 'running' }), { type: 'pause' })).toMatchObject({ status: 'paused', stepId: 'b' });
  });

  it('resume continues the place, or restarts a finished guide from the top', () => {
    expect(reduce(ORDER, base({ stepId: 'b', status: 'paused' }), { type: 'resume' })).toMatchObject({ status: 'running', stepId: 'b' });
    expect(reduce(ORDER, base({ stepId: 'c', status: 'done' }), { type: 'resume' })).toMatchObject({ status: 'running', stepId: 'a' });
    expect(reduce(ORDER, base(), { type: 'resume' })).toMatchObject({ status: 'running', stepId: 'a' });
  });

  it('finish marks done, keeping the step', () => {
    expect(reduce(ORDER, base({ stepId: 'b', status: 'running' }), { type: 'finish' })).toMatchObject({ status: 'done', stepId: 'b' });
  });

  it('hide keeps the place and pauses a running guide; show un-hides', () => {
    const hidden = reduce(ORDER, base({ stepId: 'b', status: 'running' }), { type: 'hide' });
    expect(hidden).toMatchObject({ hidden: true, status: 'paused', stepId: 'b' });
    expect(reduce(ORDER, base({ status: 'done' }), { type: 'hide' }).status).toBe('done');
    expect(reduce(ORDER, hidden, { type: 'show' }).hidden).toBe(false);
  });

  it('reset clears progress but keeps the hidden choice', () => {
    const r = reduce(ORDER, base({ hidden: true, stepId: 'c', status: 'done', seen: ['a', 'b'] }), { type: 'reset' });
    expect(r).toEqual({ ...initialState, hidden: true });
  });

  it('load sanitises a stored state against the current order', () => {
    const r = reduce(ORDER, initialState, { type: 'load', state: base({ status: 'running', stepId: 'removed', seen: ['a', 'x'] }) });
    expect(r).toMatchObject({ status: 'running', stepId: 'a', seen: ['a'] });
  });

  it('seen steps are recorded once and never duplicated', () => {
    let s = reduce(ORDER, base(), { type: 'goto', stepId: 'a' });
    s = reduce(ORDER, s, { type: 'goto', stepId: 'a' });
    expect(s.seen).toEqual(['a']);
  });
});

describe('sanitize', () => {
  it('rejects anything that is not an object', () => {
    expect(sanitize(ORDER, null)).toBe(initialState);
    expect(sanitize(ORDER, 'x')).toBe(initialState);
  });

  it('unknown status falls back to new; a new guide has no step', () => {
    expect(sanitize(ORDER, { status: 'weird', stepId: 'a' })).toMatchObject({ status: 'new', stepId: 'a' });
    expect(sanitize(ORDER, { status: 'new', stepId: 'gone' })).toMatchObject({ status: 'new', stepId: null });
  });

  it('a removed step resumes from the start when the guide was in progress', () => {
    expect(sanitize(ORDER, { status: 'paused', stepId: 'gone' })).toMatchObject({ status: 'paused', stepId: 'a' });
  });

  it('keeps only known seen steps and a strict hidden flag', () => {
    expect(sanitize(ORDER, { seen: ['a', 1, 'zzz'], hidden: 'yes' })).toMatchObject({ seen: ['a'], hidden: false });
    expect(sanitize(ORDER, { seen: 'nope' })).toMatchObject({ seen: [] });
    expect(sanitize(ORDER, { hidden: true })).toMatchObject({ hidden: true });
  });
});

describe('storage', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('reads initial state when nothing is stored', () => {
    expect(readStored(ORDER)).toEqual(initialState);
  });

  it('round-trips a written state through sanitize', () => {
    writeStored(base({ status: 'paused', stepId: 'b', seen: ['a', 'b'] }));
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({ stepId: 'b' });
    expect(readStored(ORDER)).toMatchObject({ status: 'paused', stepId: 'b', seen: ['a', 'b'] });
  });

  it('corrupt JSON reads as initial state', () => {
    localStorage.setItem(STORAGE_KEY, '{nope');
    expect(readStored(ORDER)).toEqual(initialState);
  });

  it('a blocked store reads as initial state and a failed write is silent', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readStored(ORDER)).toEqual(initialState);
    expect(() => writeStored(initialState)).not.toThrow();
  });
});

describe('progress', () => {
  it('is zero for an empty guide, 100 once done, else by steps seen', () => {
    expect(progress([], base())).toBe(0);
    expect(progress(ORDER, base({ status: 'done' }))).toBe(100);
    expect(progress(ORDER, base({ seen: ['a'] }))).toBe(33);
    expect(progress(ORDER, base({ seen: ['a', 'b', 'c'] }))).toBe(100);
  });
});
