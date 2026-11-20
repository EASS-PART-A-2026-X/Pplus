import { useEffect, useRef } from 'react';
import type { SceneExt, WarehouseScene } from '../scene';

/**
 * Attaches a scene extension while `on` is true. The extension is built once per attach and reads
 * fresh page state through `latest`, so re-renders do not tear it down.
 */
export function useSceneExt<T>(
  scene: WarehouseScene | null,
  on: boolean,
  state: T,
  make: (scene: WarehouseScene, latest: { current: T }) => SceneExt,
) {
  const latest = useRef(state);
  latest.current = state;
  const makeRef = useRef(make);
  makeRef.current = make;
  useEffect(() => {
    if (!scene || !on) return;
    return scene.use(makeRef.current(scene, latest));
  }, [scene, on]);
  return latest;
}
