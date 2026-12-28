import { Plus, Send, Square, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useLocation } from 'react-router';
import { api, unwrap, ApiError } from '@/api/client';
import { Button, IconButton, Skeleton, Textarea } from '@/components/ui';
import { cx } from '@/lib/cx';
import { useMedia } from '@/lib/use-media';
import { ActionCard } from './action-card';
import { useConversation, useConversationBusy, useConversations, useDecideActions, useDeleteConversation, useDocumentVisible, useSendMessage } from './hooks';
import { EmptyPrompts, ErrorNotice, LiveBubble, MessageList, QueuedLine, StepList, useSlowStart } from './messages';
import { STOP_FAILED, DELETE_ASK, DELETE_BUSY, DELETE_CANCEL, DELETE_CONFIRM, DELETE_CONVERSATION, DELETE_FAILED, STOP, STOP_LABEL, TEST_MODE, TEST_MODE_HELP, queuedText } from './copy';
import { pageContext } from './page-context';
import type { ConversationSummary, PageContext } from './types';

/** Desktop: a drawer on inline-end that stays mounted across routes. Phone (< 768 px): a full-screen sheet. */
export function AssistantPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const phone = useMedia('(max-width: 767px)');
  // Nothing is fetched or rendered until the first open; after that the panel only hides, so a turn in flight and a draft survive.
  const [ever, setEver] = useState(open);
  if (open && !ever) setEver(true);

  const opener = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (open) opener.current = document.activeElement;
  }, [open]);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) {
      // A tap on iOS does not focus a button, so the opener can be `body`: then the launcher (if shown) takes the focus back.
      const o = opener.current;
      const target =
        o instanceof HTMLElement && o !== document.body && o.isConnected
          ? o
          : document.querySelector<HTMLElement>(`[data-assistant-launcher='${phone ? 'floating' : 'bar'}']`);
      target?.focus();
    }
    wasOpen.current = open;
  }, [open, phone]);

  const box = useRef<HTMLElement | null>(null);
  useModalSheet(box, phone && open);

  if (!ever) return null;
  const close = () => onOpenChange(false);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.stopPropagation();
      close();
    }
    if (e.key === 'Tab' && phone) wrapTab(e, e.currentTarget as HTMLElement);
  };
  const shared = {
    'aria-label': 'העוזר',
    hidden: !open,
    onKeyDown,
    ref: box as React.Ref<never>,
    'data-assistant-panel': phone ? 'sheet' : 'drawer',
    className: cx(
      'no-print fixed z-50 flex-col bg-paper',
      open ? 'flex' : 'hidden',
      phone
        ? 'inset-0 h-dvh'
        : 'inset-y-0 end-0 w-[400px] max-w-[100vw] border-s border-line shadow-float',
    ),
  };
  const body = <Body open={open} phone={phone} onClose={close} />;
  return phone ? (
    <div role="dialog" aria-modal="true" {...shared}>
      {body}
    </div>
  ) : (
    <aside {...shared}>{body}</aside>
  );
}

const FOCUSABLE = 'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** Tab at the last control goes to the first (and Shift+Tab the other way): the sheet is modal. */
function wrapTab(e: KeyboardEvent, root: HTMLElement) {
  const items = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
  if (items.length === 0) return;
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const a = document.activeElement;
  if (e.shiftKey && (a === first || !root.contains(a))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (a === last || !root.contains(a))) {
    e.preventDefault();
    first.focus();
  }
}

/** While the phone sheet is open everything else on the page is inert (no Tab, no screen-reader reach). */
function useModalSheet(ref: { current: HTMLElement | null }, active: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    const marked: Element[] = [];
    for (let node: Element = el; node.parentElement; node = node.parentElement) {
      for (const sib of node.parentElement.children) {
        if (sib !== node && !sib.hasAttribute('inert') && sib.tagName !== 'SCRIPT') {
          sib.setAttribute('inert', '');
          marked.push(sib);
        }
      }
    }
    return () => marked.forEach((m) => m.removeAttribute('inert'));
  }, [ref, active]);
}

function Body({ open, phone, onClose }: { open: boolean; phone: boolean; onClose: () => void }) {
  const { pathname } = useLocation();
  const page = useMemo(() => pageContext(pathname), [pathname]);
  const list = useConversations();
  // undefined = the most recent conversation, null = a new one (created with its first message).
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const [initial, setInitial] = useState<{ id: string; text: string } | null>(null);

  const latest = useMemo(
    () => [...(list.data ?? [])].sort((a: ConversationSummary, b: ConversationSummary) => b.created_at.localeCompare(a.created_at))[0]?.id,
    [list.data],
  );
  const id = chosen !== undefined ? chosen : list.isPending ? undefined : (latest ?? null);
  const [busyNew, setBusyNew] = useState(false);
  const [askDelete, setAskDelete] = useState(false);
  const trash = useRef<HTMLButtonElement>(null);
  const confirmDelete = useRef<HTMLButtonElement>(null);
  const closeDelete = () => {
    setAskDelete(false);
    trash.current?.focus();
  };
  useEffect(() => {
    if (askDelete) confirmDelete.current?.focus();
  }, [askDelete]);
  const remove = useDeleteConversation();
  const running = useConversationBusy(id ?? '');
  const hasConversation = typeof id === 'string';

  return (
    <>
      <header className={cx('flex items-center gap-2 border-b border-line px-4 py-3', phone && 'pt-[max(12px,env(safe-area-inset-top))]')}>
        <h2 className="flex-1 text-title-s font-semibold text-ink">העוזר</h2>
        <Button
          size="s"
          variant="quiet"
          icon={<Plus className="size-4" aria-hidden />}
          disabled={id === null || id === undefined || busyNew}
          onClick={() => setChosen(null)}
        >
          שיחה חדשה
        </Button>
        {hasConversation && (
          <IconButton
            ref={trash}
            label={DELETE_CONVERSATION}
            aria-expanded={askDelete}
            onClick={() => {
              remove.reset();
              setAskDelete((v) => !v);
            }}
          >
            <Trash2 className="size-5" aria-hidden />
          </IconButton>
        )}
        <IconButton label="סגור" onClick={onClose}>
          <X className="size-5" aria-hidden />
        </IconButton>
      </header>
      {hasConversation && askDelete && (
        <div
          role="group"
          aria-label={DELETE_CONVERSATION}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation(); // closes this prompt, not the panel
              closeDelete();
            }
          }}
          className="flex flex-col gap-2 border-b border-line bg-danger-tint px-4 py-3">
          <p className="text-[13.5px] text-ink">{DELETE_ASK}</p>
          {running && <p className="text-[13px] text-ink-2">{DELETE_BUSY}</p>}
          {remove.isError && (
            <p role="alert" className="text-[13px] text-danger">
              {remove.error instanceof ApiError && remove.error.code === 'assistant.turn_in_progress' ? DELETE_BUSY : DELETE_FAILED}
            </p>
          )}
          <div className="flex gap-2">
            <Button
              ref={confirmDelete}
              size="s"
              variant="danger"
              loading={remove.isPending}
              disabled={running}
              onClick={() =>
                remove.mutate(id, {
                  onSuccess: () => {
                    setAskDelete(false);
                    setChosen(null);
                  },
                })
              }
            >
              {DELETE_CONFIRM}
            </Button>
            <Button size="s" variant="quiet" onClick={closeDelete}>
              {DELETE_CANCEL}
            </Button>
          </div>
        </div>
      )}
      {id === undefined ? (
        <div className="flex flex-1 flex-col gap-3 p-4" aria-busy>
          <Skeleton className="h-10 w-3/4" />
          <Skeleton className="h-10 w-1/2" />
        </div>
      ) : id === null ? (
        <Starter
          open={open}
          busy={busyNew}
          setBusy={setBusyNew}
          onCreated={(cid, text) => {
            setInitial({ id: cid, text });
            setChosen(cid);
          }}
        />
      ) : (
        <Conversation
          key={id}
          id={id}
          open={open}
          page={page}
          initial={initial?.id === id ? initial.text : undefined}
          onInitialSent={() => setInitial(null)}
        />
      )}
    </>
  );
}

/** No conversation yet: the first message creates one, then the keyed view takes over and sends it. */
function Starter({
  open,
  busy,
  setBusy,
  onCreated,
}: {
  open: boolean;
  busy: boolean;
  setBusy: (b: boolean) => void;
  onCreated: (id: string, text: string) => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<{ code: string; message?: string; text: string } | null>(null);
  const create = async (t: string): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const c = await unwrap(api.POST('/api/v1/assistant/conversations'));
      onCreated(c.id, t);
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? { code: e.code, message: e.problem?.message_he, text: t } : { code: 'assistant.network', text: t });
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="flex flex-col gap-4">
          <EmptyPrompts onPick={setText} />
          {error && <ErrorNotice code={error.code} messageHe={error.message} busy={busy} onRetry={() => void create(error.text)} />}
        </div>
      </div>
      <Composer open={open} value={text} onChange={setText} disabled={busy} onSend={(t) => void create(t).then((ok) => ok && setText(''))} />
    </>
  );
}

function Conversation({
  id,
  open,
  page,
  initial,
  onInitialSent,
}: {
  id: string;
  open: boolean;
  page: PageContext;
  initial?: string;
  onInitialSent: () => void;
}) {
  // A closed panel or a background tab does no polling; opening it again looks once at once.
  const visible = useDocumentVisible();
  const active = open && visible;
  const detail = useConversation(id, active);
  const messages = useMemo(() => detail.data?.messages ?? [], [detail.data]);
  const sender = useSendMessage(id);
  const decide = useDecideActions(id, active);
  const busy = sender.busy || decide.busy;
  const [last, setLast] = useState<'send' | 'decide'>('send');
  const [text, setText] = useState('');
  // The sent text shows at once; it hands over to the stored message when the conversation refetches.
  const [sent, setSent] = useState<{ text: string; base: number } | null>(null);
  // Message count when the running turn began: the live answer hands over to the first stored assistant message after it.
  const [liveBase, setLiveBase] = useState(0);

  const send = useCallback(
    (t: string) => {
      setLast('send');
      setSent({ text: t, base: messages.length });
      setLiveBase(messages.length);
      void sender.send(t, page);
    },
    [sender, page, messages.length],
  );

  const started = useRef(false);
  useEffect(() => {
    if (initial === undefined || started.current) return;
    // Next task, not now: StrictMode mounts, unmounts and mounts again, and the unmount aborts a running stream.
    // A message sent in the first pass would lose its live steps and leave the stop button on for good.
    const t = setTimeout(() => {
      started.current = true;
      onInitialSent();
      send(initial);
    }, 0);
    return () => clearTimeout(t);
  }, [initial, onInitialSent, send]);

  const failed = last === 'decide' ? decide.error : sender.error;
  const failedMessage = last === 'decide' ? decide.errorMessage : sender.errorMessage;
  const refetch = detail.refetch;
  useEffect(() => {
    if (decide.error) void refetch(); // an expired or half-applied batch: show what the server says now
  }, [decide.error, refetch]);

  const cards = (detail.data?.pending ?? []).filter(
    (a) => a.status === 'pending' || a.status === 'executing' || a.status === 'superseded' || a.status === 'failed',
  );
  const multi = decide.cardCount >= 2;
  const steps = last === 'decide' ? decide.steps : sender.steps;
  const liveText = last === 'decide' ? decide.liveText : sender.liveText;
  const queued = last === 'decide' ? decide.queued : sender.queued;
  // Shown from the first fragment until the stored answer arrives: no gap, no second bubble.
  const showLive = liveText !== '' && !messages.slice(liveBase).some((m) => m.role === 'assistant');
  const streaming = busy;
  // The loading hint means "nothing has arrived yet": a streamed fragment, a queue position or a step all end it.
  const slow = useSlowStart(streaming && liveText === '' && queued === null, steps.length);

  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, steps.length, cards.length, failed, sent, liveText.length, queued]);

  const [announce, setAnnounce] = useState('');
  const lastStep = steps[steps.length - 1]?.label_he;
  const stepCount = steps.length;
  useEffect(() => {
    // A zero-width space on every other step makes a repeated label a new text node, so it is read again.
    if (streaming && lastStep) setAnnounce(lastStep + (stepCount % 2 ? '' : '​'));
  }, [streaming, lastStep, stepCount]);
  // Announced once, when the turn enters the queue; the visible line then updates silently.
  const wasQueued = useRef(false);
  useEffect(() => {
    const now = streaming && queued !== null;
    if (now && !wasQueued.current && queued !== null) setAnnounce(queuedText(queued));
    wasQueued.current = now;
  }, [streaming, queued]);
  const lastMsg = messages[messages.length - 1];
  const seen = useRef<number | null>(null);
  const loaded = !detail.isPending;
  useEffect(() => {
    if (!loaded) return;
    if (seen.current !== null && messages.length > seen.current && lastMsg?.role === 'assistant') setAnnounce(lastMsg.text);
    seen.current = messages.length;
  }, [loaded, messages.length, lastMsg]);

  const showSent = sent !== null && messages.length <= sent.base;
  const empty = messages.length === 0 && !showSent && cards.length === 0 && !streaming;

  return (
    <>
      <div role="status" aria-live="polite" className="sr-only">
        {announce}
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="flex flex-col gap-4">
          {detail.data?.mode === 'test' && (
            <p
              data-testid="assistant-test-mode"
              title={TEST_MODE_HELP}
              className="w-fit rounded-full border border-line bg-mist px-2.5 py-0.5 text-[12px] font-medium text-ink-2"
            >
              {TEST_MODE}
            </p>
          )}
          {detail.isPending && <Skeleton className="h-10 w-3/4" />}
          {empty && !detail.isPending && <EmptyPrompts onPick={setText} />}
          <MessageList messages={messages} pendingUser={showSent ? sent.text : undefined} conversationId={id} />
          {cards.length > 0 && (
            <div className="flex flex-col gap-3">
              {cards.map((a) => (
                <ActionCard
                  key={a.id}
                  action={a}
                  multi={multi}
                  choice={decide.choices[a.tool_call_id]}
                  disabled={busy}
                  leased={decide.isLeased(a)}
                  lapsed={decide.isLapsed(a)}
                  unknown={decide.isUnknown(a)}
                  onChoose={(approved) => {
                    setLast('decide');
                    setLiveBase(messages.length);
                    decide.choose(a.tool_call_id, approved);
                  }}
                />
              ))}
              {multi && (
                <div className="flex flex-wrap items-center gap-2">
                  {!decide.anyLapsed && (
                    <>
                      <Button size="s" disabled={busy} onClick={() => decide.chooseAll(true)}>
                        אשר הכול
                      </Button>
                      <Button size="s" disabled={busy} onClick={() => decide.chooseAll(false)}>
                        בטל הכול
                      </Button>
                    </>
                  )}
                  <Button
                    variant="primary"
                    size="s"
                    className="ms-auto"
                    disabled={!decide.canSubmit || busy}
                    loading={decide.submitting}
                    onClick={() => {
                      setLast('decide');
                      setLiveBase(messages.length);
                      void decide.submit();
                    }}
                  >
                    שלח החלטות
                  </Button>
                </div>
              )}
            </div>
          )}
          {showLive && (
            <ol aria-label="תשובה בכתיבה" className="flex flex-col">
              <LiveBubble text={liveText} streaming={streaming} />
            </ol>
          )}
          {streaming && queued !== null && <QueuedLine position={queued} />}
          {streaming && <StepList steps={steps} hint={slow} />}
          {failed && !streaming && !(last === 'decide' && failed === 'assistant.action_not_pending' && decide.cards.length === 0) && (
            <ErrorNotice
              code={failed}
              messageHe={failedMessage}
              onRetry={last === 'send' ? () => void sender.retry() : undefined}
              busy={busy}
            />
          )}
        </div>
      </div>
      <Composer
        open={open}
        value={text}
        onChange={setText}
        disabled={busy}
        onStop={last === 'send' && sender.streaming ? () => void sender.stop() : undefined}
        stopping={sender.stopping}
        stopFailed={sender.stopFailed}
        onSend={(t) => {
          send(t);
          setText('');
        }}
      />
    </>
  );
}

function Composer({
  open,
  value,
  onChange,
  disabled,
  onSend,
  onStop,
  stopping,
  stopFailed,
}: {
  open: boolean;
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
  onSend: (text: string) => void;
  /** Set while a message turn streams: the button that stops it replaces "שלח". */
  onStop?: () => void;
  stopping?: boolean;
  stopFailed?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const stopRef = useRef<HTMLButtonElement>(null);
  const stoppable = onStop !== undefined;
  // The textarea is disabled while the answer streams, which drops focus; the stop button takes it so the keyboard has a target.
  useEffect(() => {
    if (!open || !stoppable) return;
    const a = document.activeElement;
    if (!a || a === document.body || ref.current?.closest('[data-assistant-panel]')?.contains(a)) stopRef.current?.focus();
  }, [open, stoppable]);
  // On opening: always. When a turn ends: only if focus was in the panel (a disabled composer drops it to body), never from the page.
  useEffect(() => {
    if (open) ref.current?.focus();
  }, [open]);
  useEffect(() => {
    if (!open || disabled) return;
    const a = document.activeElement;
    if (!a || a === document.body || ref.current?.closest('[data-assistant-panel]')?.contains(a)) ref.current?.focus();
  }, [open, disabled]);
  const submit = () => {
    const t = value.trim();
    if (t && !disabled) onSend(t);
  };
  return (
    <>
    {stoppable && stopFailed && (
      <p role="alert" className="border-t border-line bg-paper px-3 pt-2 text-[12.5px] text-danger">
        {STOP_FAILED}
      </p>
    )}
    <form
      className="flex items-end gap-2 border-t border-line bg-paper p-3 pb-[max(12px,env(safe-area-inset-bottom))]"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Textarea
        ref={ref}
        aria-label="הודעה לעוזר"
        rows={2}
        value={value}
        disabled={disabled}
        placeholder="כתבו הודעה…"
        className="min-h-0 flex-1 resize-none"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
      />
      {stoppable ? (
        <Button
          ref={stopRef}
          type="button"
          variant="secondary"
          aria-label={STOP_LABEL}
          aria-disabled={stopping || undefined}
          icon={<Square className="size-4" aria-hidden />}
          onClick={() => {
            if (!stopping) onStop();
          }}
        >
          {STOP}
        </Button>
      ) : (
        <Button type="submit" variant="primary" disabled={disabled || !value.trim()} icon={<Send className="size-4 -scale-x-100" aria-hidden />}>
          שלח
        </Button>
      )}
    </form>
    </>
  );
}
