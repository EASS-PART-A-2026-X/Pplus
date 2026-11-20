import { expect, test } from '@playwright/test';
import { CHAPTERS, ORDER, STEPS } from '../../src/features/guide/content';
import { initialState, progress, reduce, sanitize, type GuideAction, type GuideState } from '../../src/features/guide/state';

const order = ['a.1', 'a.2', 'b.1'];
const run = (actions: GuideAction[], from: GuideState = initialState) => actions.reduce((s, a) => reduce(order, s, a), from);

test.describe('guide state', () => {
  test('start opens the first step and records it as seen', () => {
    const s = run([{ type: 'start' }]);
    expect(s).toMatchObject({ status: 'running', stepId: 'a.1', seen: ['a.1'] });
  });

  test('start at a chapter; an unknown step falls back to the first', () => {
    expect(run([{ type: 'start', stepId: 'b.1' }]).stepId).toBe('b.1');
    expect(run([{ type: 'start', stepId: 'nope' }]).stepId).toBe('a.1');
  });

  test('next and prev walk the order; next on the last step finishes', () => {
    let s = run([{ type: 'start' }, { type: 'next' }, { type: 'next' }]);
    expect(s).toMatchObject({ stepId: 'b.1', seen: ['a.1', 'a.2', 'b.1'] });
    s = reduce(order, s, { type: 'prev' });
    expect(s.stepId).toBe('a.2');
    expect(reduce(order, run([{ type: 'start' }]), { type: 'prev' }).stepId).toBe('a.1');
    expect(run([{ type: 'start', stepId: 'b.1' }, { type: 'next' }]).status).toBe('done');
  });

  test('pause keeps the place and resume returns to it', () => {
    const paused = run([{ type: 'start' }, { type: 'next' }, { type: 'pause' }]);
    expect(paused).toMatchObject({ status: 'paused', stepId: 'a.2' });
    expect(reduce(order, paused, { type: 'resume' })).toMatchObject({ status: 'running', stepId: 'a.2' });
  });

  test('"later" on the invitation pauses at the first step without marking it seen', () => {
    expect(run([{ type: 'pause' }])).toMatchObject({ status: 'paused', stepId: 'a.1', seen: [] });
  });

  test('hide keeps progress; show brings back the paused guide at the same step', () => {
    const hidden = run([{ type: 'start' }, { type: 'next' }, { type: 'hide' }]);
    expect(hidden).toMatchObject({ hidden: true, status: 'paused', stepId: 'a.2', seen: ['a.1', 'a.2'] });
    expect(reduce(order, hidden, { type: 'show' })).toMatchObject({ hidden: false, status: 'paused', stepId: 'a.2' });
  });

  test('resume after finishing starts again from the top, keeping what was seen', () => {
    const done = run([{ type: 'start', stepId: 'b.1' }, { type: 'next' }]);
    expect(reduce(order, done, { type: 'resume' })).toMatchObject({ status: 'running', stepId: 'a.1', seen: ['b.1', 'a.1'] });
  });

  test('reset clears progress but keeps the hidden choice', () => {
    const s = run([{ type: 'start' }, { type: 'hide' }, { type: 'reset' }]);
    expect(s).toEqual({ ...initialState, hidden: true });
  });

  test('progress counts seen steps; done is 100', () => {
    expect(progress(order, run([{ type: 'start' }]))).toBe(33);
    expect(progress(order, run([{ type: 'start', stepId: 'b.1' }, { type: 'next' }]))).toBe(100);
  });

  test('sanitize survives junk and steps removed from the guide', () => {
    expect(sanitize(order, null)).toEqual(initialState);
    expect(sanitize(order, 'x')).toEqual(initialState);
    expect(sanitize(order, { status: 'weird', hidden: 'yes' })).toEqual(initialState);
    expect(sanitize(order, { status: 'paused', stepId: 'gone', seen: ['a.1', 'gone', 3], hidden: true })).toEqual({
      v: 1,
      status: 'paused',
      hidden: true,
      stepId: 'a.1',
      seen: ['a.1'],
    });
  });
});

test.describe('guide content', () => {
  test('step ids are unique and prefixed with their chapter', () => {
    expect(new Set(ORDER).size).toBe(ORDER.length);
    for (const c of CHAPTERS) for (const s of c.steps) expect(s.id.startsWith(`${c.id}.`), s.id).toBe(true);
  });

  test('every step has a title and text, and screens point at real routes', () => {
    const routes = /^\/(today|items(\/new)?|warehouse|receipts(\/new)?|moves|customers|settings\/(profile|rules|reasons|ledger|guide))$/;
    for (const s of STEPS) {
      expect(s.title.trim(), s.id).not.toBe('');
      expect(s.body.join('').trim(), s.id).not.toBe('');
      if (s.screen && s.screen.go !== 'first-item') expect(s.screen.go, s.id).toMatch(routes);
    }
  });

  test('covers every screen of the app', () => {
    const goes = new Set(STEPS.map((s) => s.screen?.go));
    for (const go of ['/today', '/items', '/items/new', 'first-item', '/receipts', '/receipts/new', '/warehouse', '/moves', '/customers', '/settings/profile', '/settings/rules', '/settings/reasons', '/settings/ledger', '/settings/guide'])
      expect(goes.has(go), go).toBe(true);
  });
});
