import { AlertCircle, Check, Loader2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BidiText } from '@/components/bidi';
import { Button } from '@/components/ui';
import { cx } from '@/lib/cx';
import { LOADING_AFTER_MS, LOADING_MODEL, PROMPTS, RETRYABLE, errorText, queuedText } from './copy';
import { FeedbackBar } from './feedback';
import type { ChatMessage, Step } from './types';

export function MessageList({
  messages,
  pendingUser,
  conversationId,
}: {
  messages: ChatMessage[];
  pendingUser?: string;
  /** With it, every stored assistant answer gets its thumbs up/down. */
  conversationId?: string;
}) {
  return (
    <ol aria-label="השיחה" className="flex flex-col gap-3">
      {messages.map((m, i) => (
        <Bubble
          key={`${m.at}-${i}`}
          role={m.role}
          text={m.text}
          after={conversationId && m.role === 'assistant' && m.id ? <FeedbackBar conversationId={conversationId} message={m} /> : undefined}
        />
      ))}
      {pendingUser !== undefined && <Bubble role="user" text={pendingUser} />}
    </ol>
  );
}

/**
 * The answer as it is generated. It is not itself a live region: fragments are not announced; the panel's single
 * polite status region announces the finished answer once. `aria-busy` marks it as still changing.
 */
export function LiveBubble({ text, streaming }: { text: string; streaming: boolean }) {
  return <Bubble role="assistant" text={text} live={{ busy: streaming }} />;
}

/** "Waiting in line" status of a turn whose model slot is taken; gone with the next event. */
export function QueuedLine({ position }: { position: number }) {
  return (
    <p data-testid="assistant-queued" className="flex items-center gap-2 text-[13.5px] text-ink-2">
      <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
      <span>{queuedText(position)}</span>
    </p>
  );
}

function Bubble({ role, text, live, after }: { role: 'user' | 'assistant'; text: string; live?: { busy: boolean }; after?: React.ReactNode }) {
  const mine = role === 'user';
  return (
    <li
      className={cx('flex', after ? 'flex-col' : '', mine ? (after ? 'items-start' : 'justify-start') : after ? 'items-end' : 'justify-end')}
      data-role={role}
      {...(live ? { 'aria-busy': live.busy, 'data-live': 'true' } : {})}
    >
      <div
        className={cx(
          'max-w-[88%] rounded-m px-3.5 py-2.5 text-[14.5px] leading-relaxed break-words whitespace-pre-wrap',
          mine ? 'bg-bag-tint text-ink' : 'bg-mist text-ink',
        )}
      >
        <span className="sr-only">{mine ? 'אתם: ' : 'העוזר: '}</span>
        <BidiText text={text} />
      </div>
      {after}
    </li>
  );
}

/** The tool calls of the running turn, live. */
export function StepList({ steps, hint }: { steps: Step[]; hint: boolean }) {
  return (
    <div className="flex flex-col gap-1.5 text-[13.5px] text-ink-2">
      {steps.length > 0 && (
        <ul aria-label="התקדמות" className="flex flex-col gap-1.5">
          {steps.map((s, i) => (
            <li key={i} className="flex items-center gap-2" data-step-status={s.status}>
              {s.status === 'running' ? (
                <Loader2 className="size-4 shrink-0 animate-spin text-ink-2" aria-hidden />
              ) : s.status === 'ok' ? (
                <Check className="size-4 shrink-0 text-bag" aria-hidden />
              ) : (
                <X className="size-4 shrink-0 text-danger" aria-hidden />
              )}
              <span>{s.label_he}</span>
              {s.status === 'failed' && <span className="sr-only">נכשל</span>}
            </li>
          ))}
        </ul>
      )}
      {hint && <p>{LOADING_MODEL}</p>}
    </div>
  );
}

/** True once a turn has been silent for 3 s: the local model is probably loading. Any new step resets it. */
export function useSlowStart(streaming: boolean, steps: number): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!streaming) return;
    const t = setTimeout(() => setSlow(true), LOADING_AFTER_MS);
    return () => clearTimeout(t);
  }, [streaming, steps]);
  return slow && steps === 0;
}

export function ErrorNotice({
  code,
  messageHe,
  onRetry,
  busy,
}: {
  code: string;
  messageHe?: string;
  onRetry?: () => void;
  busy?: boolean;
}) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2 rounded-m border border-danger/40 bg-danger-tint px-3.5 py-3">
      <p className="flex items-start gap-2 text-[13.5px] text-danger">
        <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>{errorText(code, messageHe)}</span>
      </p>
      {onRetry && RETRYABLE.has(code) && (
        <Button size="s" onClick={onRetry} disabled={busy}>
          נסו שוב
        </Button>
      )}
    </div>
  );
}

export function EmptyPrompts({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[14px] text-ink-2">שאלו על המלאי, או בקשו לבצע פעולה. כל שינוי מחכה לאישור שלכם.</p>
      <ul className="flex flex-col gap-2">
        {PROMPTS.map((p) => (
          <li key={p}>
            <button
              type="button"
              onClick={() => onPick(p)}
              className="w-full rounded-m border border-line px-3.5 py-2.5 text-start text-[14px] text-ink transition-colors hover:bg-mist"
            >
              {p}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
