import { toast } from 'sonner';

/**
 * Forgiveness over confirmation (G-3): the action has already happened; the toast offers "בטל"
 * for a few seconds. Use it for reversible actions (deactivate an item, switch a capability,
 * delete a draft, remove a line). Posting and reversing documents keep their confirm dialog.
 *
 *   await deactivate(item);
 *   toastUndo({ message: 'המוצר הושבת', undo: () => reactivate(item) });
 *
 * Deferred commit: do the change locally, send it in `onCommit` (runs once the toast closes
 * without an undo), and let `undo` just restore the local state.
 */
export type UndoOptions = {
  message: string;
  /** Reverses the action. A rejected promise shows an error toast and leaves the action in place. */
  undo: () => unknown | Promise<unknown>;
  /** How long "בטל" stays. Default 6 s. */
  timeoutMs?: number;
  description?: string;
  /** Button label. Default "בטל". */
  undoLabel?: string;
  /** Toast after a successful undo. Default "בוטל"; `false` for none. */
  undoneMessage?: string | false;
  /** Runs once when the toast closes (time out, swipe, ✕) without an undo. */
  onCommit?: () => void;
};

/** The few sonner calls used, so the flow can be unit-tested with a fake. */
export type Toaster = {
  (message: string, data?: Record<string, unknown>): string | number;
  success: (message: string, data?: Record<string, unknown>) => string | number;
  error: (message: string, data?: Record<string, unknown>) => string | number;
  dismiss: (id?: string | number) => unknown;
};

export type UndoHandle = {
  id: string | number;
  /** Runs the undo now (as if "בטל" was pressed). Resolves true when it ran and succeeded. */
  undo: () => Promise<boolean>;
  /** Closes the toast and commits. */
  dismiss: () => void;
};

export function toastUndo(opts: UndoOptions, toaster: Toaster = toast as unknown as Toaster): UndoHandle {
  const { message, undo, timeoutMs = 6000, description, undoLabel = 'בטל', undoneMessage = 'בוטל', onCommit } = opts;
  let settled = false;

  const commit = () => {
    if (settled) return;
    settled = true;
    onCommit?.();
  };

  const runUndo = async () => {
    if (settled) return false;
    settled = true;
    toaster.dismiss(id);
    try {
      await undo();
      if (undoneMessage) toaster.success(undoneMessage);
      return true;
    } catch (e) {
      toaster.error(e instanceof Error && e.message ? `הביטול נכשל: ${e.message}` : 'הביטול נכשל. נסה שוב.');
      return false;
    }
  };

  const id = toaster(message, {
    description,
    duration: timeoutMs,
    action: {
      label: undoLabel,
      onClick: (e?: { preventDefault?: () => void }) => {
        e?.preventDefault?.();
        void runUndo();
      },
    },
    onAutoClose: commit,
    onDismiss: commit,
  });

  return {
    id,
    undo: runUndo,
    dismiss: () => {
      toaster.dismiss(id);
      commit();
    },
  };
}
