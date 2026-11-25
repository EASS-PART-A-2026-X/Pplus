/*
 * A stand-in for three.js's WebGL renderer. jsdom has no WebGL context, so the scene's own code
 * (meshes, materials, the camera, the controls) runs for real while every GPU call is a no-op.
 * Tests opt in with `vi.mock('three', async (orig) => threeWithFakeRenderer(await orig()))`.
 */
type AnyFn = (...args: unknown[]) => unknown;

class FakeWebGLRenderer {
  domElement: HTMLCanvasElement = document.createElement('canvas');
  shadowMap = { enabled: false, type: 0 };
  // Real state the scene reads back (the see-through lab compares against it), not a GPU call.
  clippingPlanes: unknown[] = [];
  constructor() {
    // Any GPU call the scene makes (render, setSize, setPixelRatio, dispose, …) does nothing.
    return new Proxy(this, {
      get(target, prop, receiver) {
        if (prop in target) return Reflect.get(target, prop, receiver);
        if (typeof prop === 'symbol') return undefined;
        const noop: AnyFn = () => undefined;
        return noop;
      },
      set(target, prop, value) {
        (target as unknown as Record<string | symbol, unknown>)[prop] = value;
        return true;
      },
    });
  }
}

export function threeWithFakeRenderer<T extends object>(actual: T): T & { WebGLRenderer: typeof FakeWebGLRenderer } {
  return { ...actual, WebGLRenderer: FakeWebGLRenderer as unknown as typeof FakeWebGLRenderer };
}
