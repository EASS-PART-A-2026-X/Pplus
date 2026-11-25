import { useEffect, useRef, useState, type RefObject } from 'react';
import type { SceneCallbacks, SceneExt, WarehouseScene } from './scene';

/** How long the scene stays alive with no screen showing it before its GPU memory is freed. */
export const IDLE_DISPOSE_MS = 60_000;

type Make = (host: HTMLElement, cb: SceneCallbacks) => WarehouseScene | Promise<WarehouseScene>;

/** three.js (~700 kB) loads with the first map, not with the app shell that owns the host. */
const loadScene: Make = async (host, cb) => {
  const { WarehouseScene: Scene } = await import('./scene');
  return new Scene(host, cb);
};

/**
 * Keeps one warehouse scene alive across screens. A screen acquires it into its own container and
 * releases it when it leaves; the canvas moves, the scene is not rebuilt. Unused for
 * `IDLE_DISPOSE_MS`, it is disposed, and the next acquire builds a fresh one.
 */
export class SceneHost {
  private scene: WarehouseScene | null = null;
  private current: HTMLElement | null = null;
  private exts = new Map<HTMLElement, Set<() => void>>();
  private idle: ReturnType<typeof setTimeout> | null = null;
  private park: HTMLElement | null = null;

  private building: Promise<WarehouseScene> | null = null;
  /** Containers that asked for the scene and have not released it yet. */
  private wanted = new Set<HTMLElement>();

  constructor(private make: Make = loadScene) {}

  /** The hidden element the shell mounts; the canvas waits there between screens. */
  get parking(): HTMLElement {
    if (!this.park) {
      this.park = document.createElement('div');
      this.park.hidden = true;
      this.park.setAttribute('data-scene-parking', '');
    }
    return this.park;
  }

  /** The live scene, if one exists. */
  get live(): WarehouseScene | null {
    return this.scene;
  }

  acquire(container: HTMLElement, cb: SceneCallbacks): Promise<WarehouseScene> {
    this.clearIdle();
    this.wanted.add(container);
    if (this.scene) return Promise.resolve(this.mount(this.scene, container, cb));
    let made: WarehouseScene | Promise<WarehouseScene>;
    try {
      made = this.building ?? this.make(this.parking, cb);
    } catch (e) {
      this.wanted.delete(container);
      return Promise.reject(e);
    }
    if (!(made instanceof Promise)) {
      this.scene = made;
      return Promise.resolve(this.mount(made, container, cb));
    }
    this.building ??= made.then(
      (s) => {
        this.building = null;
        this.scene ??= s;
        return this.scene;
      },
      (e) => {
        this.building = null;
        throw e;
      },
    );
    return this.building.then((s) => this.mount(s, container, cb));
  }

  private mount(scene: WarehouseScene, container: HTMLElement, cb: SceneCallbacks): WarehouseScene {
    // The screen left while the scene was loading: keep the scene parked, let the idle timer free it.
    if (!this.wanted.has(container)) {
      if (!this.current) this.armIdle();
      return scene;
    }
    scene.setCallbacks(cb);
    scene.attach(container);
    this.current = container;
    if (!this.exts.has(container)) this.exts.set(container, new Set());
    return scene;
  }

  /** Attaches an extension owned by `container`; `release(container)` removes it. */
  use(container: HTMLElement, ext: SceneExt): () => void {
    const scene = this.scene;
    if (!scene) return () => {};
    const off = scene.use(ext);
    const mine = this.exts.get(container) ?? new Set<() => void>();
    this.exts.set(container, mine);
    const remove = () => {
      if (!mine.delete(remove)) return;
      off();
    };
    mine.add(remove);
    return remove;
  }

  release(container: HTMLElement): void {
    this.wanted.delete(container);
    const mine = this.exts.get(container);
    if (mine) for (const remove of [...mine]) remove();
    this.exts.delete(container);
    const scene = this.scene;
    // Another screen may already have taken the scene over; then it is not ours to park.
    if (!scene || this.current !== container) return;
    scene.setSelection(null);
    scene.setEditing(false);
    scene.setMatches(null);
    scene.resetForNextScreen();
    scene.detach();
    this.current = null;
    this.armIdle();
  }

  private armIdle() {
    this.clearIdle();
    this.idle = setTimeout(() => this.dispose(), IDLE_DISPOSE_MS);
  }

  private dispose() {
    this.idle = null;
    this.scene?.dispose();
    this.scene = null;
    this.exts.clear();
  }

  private clearIdle() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
  }
}

export const sceneHost = new SceneHost();

/**
 * Shows the shared scene inside `ref` while the calling screen is mounted. `cb` may change between
 * renders; the scene always calls the latest one. `onError` fires when the scene cannot be built.
 */
export function useHostedScene(
  ref: RefObject<HTMLElement | null>,
  cb: SceneCallbacks,
  onError?: (e: unknown) => void,
): WarehouseScene | null {
  const [scene, setScene] = useState<WarehouseScene | null>(null);
  const latest = useRef({ cb, onError });
  latest.current = { cb, onError };
  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    let live = true;
    const proxy: SceneCallbacks = {
      onPick: (s) => latest.current.cb.onPick(s),
      onHover: (h) => latest.current.cb.onHover(h),
      validate: (id, x, z) => latest.current.cb.validate(id, x, z),
      onDragEnd: (id, x, z) => latest.current.cb.onDragEnd(id, x, z),
      onDragState: (s) => latest.current.cb.onDragState(s),
    };
    sceneHost.acquire(container, proxy).then(
      (s) => live && setScene(s),
      (e) => live && latest.current.onError?.(e),
    );
    return () => {
      live = false;
      sceneHost.release(container);
      setScene(null);
    };
  }, [ref]);
  return scene;
}
