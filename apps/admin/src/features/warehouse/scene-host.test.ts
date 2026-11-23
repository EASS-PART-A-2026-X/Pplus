import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('three', async (orig) => (await import('@/test/three-webgl')).threeWithFakeRenderer(await orig<typeof import('three')>()));
import { IDLE_DISPOSE_MS, SceneHost } from './scene-host';
import type { SceneCallbacks, SceneExt } from './scene';

const cb = (): SceneCallbacks =>
  ({ onPick: vi.fn(), onHover: vi.fn(), validate: vi.fn(() => null), onDragEnd: vi.fn(), onDragState: vi.fn() }) as never;
const box = () => document.body.appendChild(document.createElement('div'));
const ext = () => ({ dispose: vi.fn() }) satisfies SceneExt;

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('SceneHost', () => {
  it('acquire twice returns the same scene', async () => {
    const h = new SceneHost();
    const a = box();
    const b = box();
    const s1 = await h.acquire(a, cb());
    h.release(a);
    const s2 = await h.acquire(b, cb());
    expect(s2).toBe(s1);
    expect(b.querySelector('canvas')).not.toBeNull();
    expect(b.querySelector('.wh-labels')).not.toBeNull();
    expect(a.querySelector('canvas')).toBeNull();
  });

  it('release removes that holder\'s extensions only', async () => {
    const h = new SceneHost();
    const a = box();
    const b = box();
    await h.acquire(a, cb());
    const ea = ext();
    const eb = ext();
    h.use(a, ea);
    h.use(b, eb);
    h.release(a);
    expect(ea.dispose).toHaveBeenCalledTimes(1);
    expect(eb.dispose).not.toHaveBeenCalled();
  });

  it('release resets selection and editing and parks the canvas', async () => {
    const h = new SceneHost();
    const a = box();
    const s = await h.acquire(a, cb());
    s.setEditing(true);
    s.setSelection({ kind: 'rack', id: 'r1' });
    h.release(a);
    expect(s.current.editing).toBe(false);
    expect(s.current.selection).toBeNull();
    expect(a.querySelector('canvas')).toBeNull();
    expect(h.parking.querySelector('canvas')).not.toBeNull();
  });

  it('release then acquire within 60 s keeps the WebGL renderer', async () => {
    vi.useFakeTimers();
    const h = new SceneHost();
    const a = box();
    const s1 = await h.acquire(a, cb());
    const spy = vi.spyOn(s1, 'dispose');
    h.release(a);
    vi.advanceTimersByTime(IDLE_DISPOSE_MS - 1);
    const s2 = await h.acquire(a, cb());
    vi.advanceTimersByTime(IDLE_DISPOSE_MS * 2);
    expect(s2).toBe(s1);
    expect(spy).not.toHaveBeenCalled();
  });

  it('acquire after dispose rebuilds clean', async () => {
    vi.useFakeTimers();
    const h = new SceneHost();
    const a = box();
    const s1 = await h.acquire(a, cb());
    const spy = vi.spyOn(s1, 'dispose');
    h.release(a);
    vi.advanceTimersByTime(IDLE_DISPOSE_MS);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(h.live).toBeNull();
    const s2 = await h.acquire(a, cb());
    expect(s2).not.toBe(s1);
    expect(a.querySelectorAll('canvas')).toHaveLength(1);
  });

  it('a screen that was taken over does not park the scene on release', async () => {
    const h = new SceneHost();
    const a = box();
    const b = box();
    await h.acquire(a, cb());
    await h.acquire(b, cb());
    h.release(a);
    expect(b.querySelector('canvas')).not.toBeNull();
  });

  it('swaps callbacks on acquire', async () => {
    const h = new SceneHost();
    const a = box();
    const first = cb();
    const second = cb();
    const s = await h.acquire(a, first);
    h.release(a);
    await h.acquire(a, second);
    (s as unknown as { cb: SceneCallbacks }).cb.onPick(null);
    expect(second.onPick).toHaveBeenCalled();
    expect(first.onPick).not.toHaveBeenCalled();
  });
});
