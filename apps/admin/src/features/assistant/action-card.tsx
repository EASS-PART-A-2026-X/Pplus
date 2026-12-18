import { ArrowLeft, Ban, Check, Loader2 } from 'lucide-react';
import { BidiText } from '@/components/bidi';
import { Button } from '@/components/ui';
import { cx } from '@/lib/cx';
import { EXECUTING, EXECUTING_LABEL, FAILED, FAILED_HELP, LAPSED, SUPERSEDED, UNKNOWN, UNKNOWN_HELP } from './copy';
import type { PendingAction } from './types';

/**
 * One pending write, as the server previewed it. Alone, the buttons decide at once. With several cards
 * they toggle the card's choice (`aria-pressed`, a ring and a check) and the panel sends them together.
 */
export function ActionCard({
  action,
  multi,
  choice,
  disabled,
  leased,
  lapsed,
  unknown,
  onChoose,
}: {
  action: PendingAction;
  multi: boolean;
  /** true = approved, false = cancelled, undefined = not decided yet. */
  choice?: boolean;
  disabled?: boolean;
  /** The server is executing this decision (lease running): nothing to press. */
  leased?: boolean;
  /** The lease ran out: only the stored decision can be sent again (`choice` holds it). */
  lapsed?: boolean;
  /** Approved, the lease ran out and the card expired: it may have been executed; nothing to press. */
  unknown?: boolean;
  onChoose: (approved: boolean) => void;
}) {
  const { preview } = action;
  const superseded = action.status === 'superseded';
  // The server settled it: `failed` with its reason, or failed with an unknown outcome (it may have run).
  const failed = action.status === 'failed' && !action.unknown;
  const isUnknown = unknown || (action.status === 'failed' && action.unknown);
  return (
    <section
      role="group"
      aria-label={preview.title_he}
      data-action-card={action.tool_call_id}
      data-state={superseded ? 'superseded' : failed ? 'failed' : isUnknown ? 'unknown' : leased ? 'executing' : lapsed ? 'lapsed' : choice === undefined ? 'open' : choice ? 'approved' : 'cancelled'}
      className={cx(
        'rounded-m border bg-paper p-3.5',
        superseded ? 'border-line opacity-70' : failed || preview.danger ? 'border-danger/40' : 'border-line-strong shadow-[0_1px_0_var(--color-line)]',
      )}
    >
      <h3 className="text-[14.5px] font-semibold text-ink">
        <BidiText text={preview.title_he} />
      </h3>
      {preview.lines.length > 0 && (
        <dl className="mt-2 divide-y divide-line text-[13.5px]">
          {preview.lines.map((l, i) => (
            <div
              key={i}
              role={preview.danger && l.label_he === 'אזהרה' ? 'alert' : undefined}
              className={cx(
                'flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1.5',
                preview.danger && l.label_he === 'אזהרה' && 'font-semibold text-danger',
              )}
            >
              <dt className="text-ink-2">
                <BidiText text={l.label_he} />
              </dt>
              <dd className="flex items-baseline gap-1.5 text-ink">
                {l.before != null && l.after != null ? (
                  <>
                    <span className="tnum text-ink-2 line-through decoration-ink-3/60">
                      <BidiText text={l.before} />
                    </span>
                    <ArrowLeft className="size-3.5 shrink-0 self-center text-ink-3" aria-hidden />
                    <span className="sr-only">שונה ל</span>
                    <span className="tnum font-semibold">
                      <BidiText text={l.after} />
                    </span>
                  </>
                ) : (
                  <span className="tnum font-medium">
                    <BidiText text={(l.after ?? l.before) as string} />
                  </span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {superseded ? (
        <p className="mt-3 text-[13px] text-ink-2">{SUPERSEDED}</p>
      ) : failed ? (
        <div role="status" className="mt-3 flex flex-col gap-1">
          <p className="text-[13.5px] font-semibold text-danger">{FAILED}</p>
          {action.error_message_he && <p className="text-[13px] text-ink-2">{action.error_message_he}</p>}
          <p className="text-[13px] text-ink-2">{FAILED_HELP}</p>
        </div>
      ) : isUnknown ? (
        <div className="mt-3 flex flex-col gap-1">
          <p className="text-[13.5px] font-semibold text-ink">{UNKNOWN}</p>
          <p className="text-[13px] text-ink-2">{UNKNOWN_HELP}</p>
        </div>
      ) : leased ? (
        <div className="mt-3 flex flex-col items-start gap-2">
          <Button variant="primary" size="s" disabled icon={<Loader2 className="size-4 animate-spin" aria-hidden />}>
            {EXECUTING_LABEL}
          </Button>
          <p className="text-[13px] text-ink-2">{EXECUTING}</p>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          {lapsed && <p className="basis-full text-[13px] text-ink-2">{LAPSED}</p>}
          {(!lapsed || choice !== false) && (
          <Button
            variant={preview.danger ? 'danger' : 'primary'}
            size="s"
            disabled={disabled}
            aria-pressed={multi ? choice === true : undefined}
            icon={multi && choice === true ? <Check className="size-4" aria-hidden /> : undefined}
            className={cx(multi && choice === true && 'ring-2 ring-bag ring-offset-2 ring-offset-paper', multi && choice === false && 'opacity-60')}
            onClick={() => onChoose(true)}
          >
            {preview.confirm_label_he}
          </Button>
          )}
          {(!lapsed || choice === false) && (
          <Button
            variant="secondary"
            size="s"
            disabled={disabled}
            aria-pressed={multi ? choice === false : undefined}
            icon={multi && choice === false ? <Ban className="size-4" aria-hidden /> : undefined}
            className={cx(multi && choice === false && 'border-ink bg-mist ring-1 ring-ink')}
            onClick={() => onChoose(false)}
          >
            בטל
          </Button>
          )}
        </div>
      )}
    </section>
  );
}
