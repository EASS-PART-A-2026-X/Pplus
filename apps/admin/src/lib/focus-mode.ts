import { useEffect, useState } from 'react';

/**
 * Focus mode (EDT-6): a task screen — a document being edited — asks the shell to step back, like a
 * checkout. While any screen holds it, `<body data-focus-mode="task">` is set and the shell hides the
 * phone's bottom tabs (`useIsFocusMode()`). Nested holders are counted, so the last one out clears it.
 *
 *   useFocusMode(editable);            // in the screen
 *   const focus = useIsFocusMode();    // in the shell
 */
const EVENT = 'pplus:focus-mode';
let holders = 0;

function apply() {
  if (typeof document === 'undefined') return;
  if (holders > 0) document.body.dataset.focusMode = 'task';
  else delete document.body.dataset.focusMode;
  window.dispatchEvent(new Event(EVENT));
}

export function isFocusMode(): boolean {
  return typeof document !== 'undefined' && document.body.dataset.focusMode === 'task';
}

/** Holds focus mode while `active` is true and the component is mounted. */
export function useFocusMode(active: boolean) {
  useEffect(() => {
    if (!active) return;
    holders += 1;
    apply();
    return () => {
      holders = Math.max(0, holders - 1);
      apply();
    };
  }, [active]);
}

/** True while some screen holds focus mode. */
export function useIsFocusMode(): boolean {
  const [on, setOn] = useState(isFocusMode);
  useEffect(() => {
    const h = () => setOn(isFocusMode());
    h();
    window.addEventListener(EVENT, h);
    return () => window.removeEventListener(EVENT, h);
  }, []);
  return on;
}
