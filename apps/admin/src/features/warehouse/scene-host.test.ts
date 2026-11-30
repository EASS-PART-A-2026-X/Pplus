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

  it('release drops an in-flight gesture, so the next tap is a single finger', async () => {
    const h = new SceneHost();
    const a = box();
    const b = box();
    const s = await h.acquire(a, cb());
    const priv = s as unknown as { touchAt: Map<number, unknown>; down: unknown };
    const canvas = a.querySelector('canvas')!;
    const touch = (type: string, id: number) =>
      new PointerEvent(type, { clientX: 10, clientY: 10, button: 0, buttons: 1, bubbles: true, pointerId: id, pointerType: 'touch' } as never);
    canvas.dispatchEvent(touch('pointerdown', 1));
    expect(priv.touchAt.size).toBe(1);
    h.release(a);
    expect(priv.touchAt.size).toBe(0);
    expect(priv.down).toBeNull();
    await h.acquire(b, cb());
    b.querySelector('canvas')!.dispatchEvent(touch('pointerdown', 2));
    expect(priv.touchAt.size).toBe(1);
  });

  it('release restores colour, view and insets and re-homes the camera for the next container', async () => {
    const h = new SceneHost();
    const a = box();
    const b = box();
    const s = await h.acquire(a, cb());
    const priv = s as unknown as { colorMode: string; view: string; insets: object; camera: { position: { set(x: number, y: number, z: number): void; x: number } } };
    s.setColorMode('fill');
    s.setView('top');
    s.setInsets({ left: 10, right: 20, top: 30, bottom: 40 });
    priv.camera.position.set(999, 999, 999);
    h.release(a);
    await h.acquire(b, cb());
    expect(priv.colorMode).toBe('real');
    expect(priv.view).toBe('3d');
    expect(priv.insets).toEqual({ left: 0, right: 0, top: 0, bottom: 0 });
    expect(priv.camera.position.x).not.toBe(999);
  });
});
