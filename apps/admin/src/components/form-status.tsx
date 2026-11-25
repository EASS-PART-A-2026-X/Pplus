import { AlertCircle, Check, Loader2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { ConfirmDialog } from '@/components/overlay';
import { cx } from '@/lib/cx';
import { autosaveText, useUnsavedGuard, type Autosave, type UnsavedGuard } from '@/lib/forms';

/**
 * Autosave status for a form's actions bar (G-4): "נשמר · לפני רגע" / "שומר…" /
 * "לא נשמר — נסה שוב" (the last one is a button that retries).
 *
 *   <AutosaveStatusText auto={auto} />
 */
export function AutosaveStatusText({ auto, className }: { auto: Autosave; className?: string }) {
  // Re-render twice a minute so "לפני רגע" ages.
  const [, tick] = useState(0);
  useEffect(() => {
    if (!auto.savedAt) return;
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, [auto.savedAt]);
  const text = autosaveText(auto.status, auto.savedAt, auto.dirty && auto.status !== 'saving');
  if (auto.status === 'error')
    return (
      // The live region wraps the button: a role on the button itself would replace "button" for assistive tech.
      <span role="status" aria-live="polite" className={cx('inline-flex', className)}>
        <button
          type="button"
          onClick={() => void auto.retry()}
          className="inline-flex items-center gap-1.5 text-[13px] font-medium text-danger hover:underline"
        >
          <AlertCircle className="size-4" aria-hidden />
          {text}
        </button>
      </span>
    );
  return (
    <span role="status" aria-live="polite" className={cx('inline-flex items-center gap-1.5 text-[13px] text-ink-2', className)}>
      {auto.status === 'saving' ? (
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
      ) : auto.status === 'saved' && !auto.dirty ? (
        <Check className="size-3.5 text-bag" aria-hidden />
      ) : null}
      {text}
    </span>
  );
}

/**
 * The "leave without saving?" question for a guard from `useUnsavedGuard`.
 *
 *   const g = useUnsavedGuard(dirty);
 *   <UnsavedChangesDialog guard={g} />
 */
export function UnsavedChangesDialog({
  guard,
  title = 'לצאת בלי לשמור?',
  body = 'יש שינויים שלא נשמרו. אם תצא עכשיו הם יאבדו.',
  confirm = 'צא בלי לשמור',
}: {
  guard: UnsavedGuard;
  title?: ReactNode;
  body?: ReactNode;
  confirm?: string;
}) {
  return (
    <ConfirmDialog
      open={guard.blocked}
      onOpenChange={(o) => !o && guard.stay()}
      title={title}
      body={body}
      confirm={confirm}
      tone="danger"
      onConfirm={guard.proceed}
    />
  );
}

/** Hook + dialog in one: `<UnsavedGuardDialog when={dirty} />`. */
export function UnsavedGuardDialog({ when, ...rest }: { when: boolean; title?: ReactNode; body?: ReactNode; confirm?: string }) {
  const guard = useUnsavedGuard(when);
  return <UnsavedChangesDialog guard={guard} {...rest} />;
}
