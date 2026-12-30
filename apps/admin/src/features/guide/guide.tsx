import { Check, ChevronLeft, ChevronRight, CircleHelp, ListTree, Pause, Play, X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { matchPath, useLocation, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useAllItems } from '@/api/hooks';
import { Button, IconButton, Kbd } from '@/components/ui';
import { cx } from '@/lib/cx';
import { toastUndo } from '@/lib/undo';
import { CHAPTERS, ORDER, STEPS, type GuideScreen } from './content';
import { progress, readStored, reduce, STORAGE_KEY, writeStored, type GuideAction, type GuideState } from './state';

type Step = (typeof STEPS)[number];

type GuideApi = {
  state: GuideState;
  step: Step | null;
  /** Percent of steps seen. */
  pct: number;
  act: (a: GuideAction) => void;
  /** True when the current page is where `screen` lives. */
  onScreen: (screen?: GuideScreen) => boolean;
  goToScreen: (screen?: GuideScreen) => void;
};

const Ctx = createContext<GuideApi | null>(null);

/** Under "המדריך הוסתר" when hiding can be undone (G-3: the shared undo toast, so "בטל" stays as long as everywhere else). */
const HIDDEN_NOTE = 'ההתקדמות נשמרה. אפשר להציג אותו שוב בהגדרות ← מדריך.';

export function useGuide() {
  const g = useContext(Ctx);
  if (!g) throw new Error('useGuide outside GuideProvider');
  return g;
}

/** Keeps the guide's progress (per device, in localStorage) and moves between screens as steps change. */
export function GuideProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GuideState>(() => readStored(ORDER));
  const ref = useRef(state);
  ref.current = state;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const firstItem = useAllItems().data?.[0]?.id;

  useEffect(() => writeStored(state), [state]);
  // Another tab paused or hid the guide: follow it, so two tabs never fight over the place.
  useEffect(() => {
    const on = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY && e.newValue) {
        try {
          setState(reduce(ORDER, ref.current, { type: 'load', state: JSON.parse(e.newValue) }));
        } catch {
          /* ignore a malformed value */
        }
      }
    };
    window.addEventListener('storage', on);
    return () => window.removeEventListener('storage', on);
  }, []);

  const onScreen = useCallback(
    (screen?: GuideScreen) =>
      !screen ||
      screen.match.some((p) => {
        const m = matchPath({ path: p, end: true }, pathname);
        return !!m && m.params.id !== 'new';
      }),
    [pathname],
  );

  const goToScreen = useCallback(
    (screen?: GuideScreen) => {
      if (!screen || onScreen(screen)) return;
      navigate(screen.go === 'first-item' ? (firstItem ? `/items/${firstItem}` : '/items') : screen.go);
    },
    [navigate, onScreen, firstItem],
  );

  const act = useCallback(
    (a: GuideAction) => {
      const prev = ref.current;
      const next = reduce(ORDER, prev, a);
      ref.current = next;
      setState(next);
      if (next.status === 'running' && next.stepId && (next.stepId !== prev.stepId || prev.status !== 'running')) {
        goToScreen(STEPS.find((s) => s.id === next.stepId)?.screen);
      }
      if (next.status === 'done' && prev.status === 'running') {
        toast.success('סיימתם את המדריך', { description: 'אפשר לחזור אליו בכל עת מהגדרות ← מדריך.' });
      }
    },
    [goToScreen],
  );

  const value = useMemo<GuideApi>(
    () => ({
      state,
      step: STEPS.find((s) => s.id === state.stepId) ?? null,
      pct: progress(ORDER, state),
      act,
      onScreen,
      goToScreen,
    }),
    [state, act, onScreen, goToScreen],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/* ── Layer: invitation, card + spotlight, or the resume pill ─────────── */

export function GuideLayer() {
  const { state } = useGuide();
  const { pathname } = useLocation();
  if (state.hidden) return null;
  // The warehouse map is a full-bleed workspace with its own panels: the first-run card would sit on the inspector, so it waits as the pill.
  if (state.status === 'new') return pathname.startsWith('/warehouse') ? <ResumePill /> : <Invitation />;
  if (state.status === 'running') return <GuideCard />;
  if (state.status === 'paused') return <ResumePill />;
  return null;
}

const dock = 'no-print fixed z-[35] inset-x-2 bottom-[76px] md:inset-x-auto md:end-6 md:bottom-6';

function Invitation() {
  const { act } = useGuide();
  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-labelledby="guide-invite-title"
      className={cx(dock, 'anim-pop w-auto rounded-m border border-line bg-paper p-5 shadow-float md:w-[380px]')}
    >
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-bag-tint text-bag">
          <CircleHelp className="size-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <h2 id="guide-invite-title" className="text-title-s font-semibold">
            סיור מודרך במערכת
          </h2>
          <p className="mt-1 text-[14px] leading-relaxed text-ink-2">
            {CHAPTERS.length} פרקים קצרים על כל המסכים. אפשר לעצור בכל שלב ולהמשיך אחר כך מאותה נקודה.
          </p>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="primary" icon={<Play className="size-4" />} onClick={() => act({ type: 'start' })}>
          התחל סיור
        </Button>
        <Button variant="secondary" onClick={() => act({ type: 'pause' })}>
          אחר כך
        </Button>
        <Button
          variant="quiet"
          onClick={() => {
            act({ type: 'hide' });
            toast('המדריך הוסתר', { description: 'אפשר להציג אותו שוב בהגדרות ← מדריך.' });
          }}
        >
          אל תציג
        </Button>
      </div>
    </section>
  );
}

function ResumePill() {
  const { state, act, step } = useGuide();
  // On a phone a truck being loaded (`?load=`) needs the bottom of the screen for its sheet: the pill waits.
  const loading = new URLSearchParams(useLocation().search).has('load');
  const at = state.stepId ? ORDER.indexOf(state.stepId) + 1 : 1;
  const started = state.seen.length > 0;
  return (
    <div
      role="region"
      aria-label="מדריך למשתמש בהשהיה"
      className={cx(dock, 'anim-pop flex items-center gap-1 rounded-full border border-line bg-paper p-1 shadow-float', loading && 'max-md:hidden')}
    >
      <button
        type="button"
        onClick={() => act({ type: 'resume' })}
        className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-full ps-3 pe-4 text-[14px] font-medium text-ink hover:bg-mist"
      >
        <Play className="size-4 shrink-0 text-bag" aria-hidden />
        <span className="truncate">{started ? 'המשך המדריך' : 'התחל את המדריך'}</span>
        {started && (
          <span className="tnum shrink-0 text-[12.5px] font-normal text-ink-3">
            {at}/{ORDER.length}
            {step ? ` · ${step.chapter.title}` : ''}
          </span>
        )}
      </button>
      <IconButton
        size="s"
        label="הסתר את המדריך"
        className="rounded-full"
        onClick={() => {
          act({ type: 'hide' });
          toastUndo({ message: 'המדריך הוסתר', description: HIDDEN_NOTE, undo: () => act({ type: 'show' }), undoneMessage: false });
        }}
      >
        <X className="size-4" />
      </IconButton>
    </div>
  );
}

/** First visible element matching `selector`, tracked every frame (layout moves as data loads). */
function useTargetRect(selector: string | undefined, active: boolean) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  useEffect(() => {
    setRect(null);
    if (!selector || !active) return;
    let raf = 0;
    let last = '';
    let scrolled = false;
    const tick = () => {
      let el: HTMLElement | null = null;
      try {
        el =
          Array.from(document.querySelectorAll<HTMLElement>(selector)).find((e) => {
            if (e.closest('[data-guide-card]')) return false;
            const r = e.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden';
          }) ?? null;
      } catch {
        el = null; // an invalid selector: show the step without a spotlight
      }
      const r = el?.getBoundingClientRect() ?? null;
      if (el && !scrolled) {
        scrolled = true;
        const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (r && (r.top < 64 || r.bottom > innerHeight)) el.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
      }
      const key = r ? `${r.x | 0},${r.y | 0},${r.width | 0},${r.height | 0}` : '';
      if (key !== last) {
        last = key;
        setRect(r);
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [selector, active]);
  return rect;
}

function Spotlight({ rect }: { rect: DOMRect }) {
  const pad = 6;
  return (
    <div
      aria-hidden
      data-guide-spotlight
      className="guide-spot no-print pointer-events-none fixed z-[34] rounded-m"
      style={{ top: rect.top - pad, left: rect.left - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 }}
    />
  );
}

function GuideCard() {
  const { state, step, act, onScreen, goToScreen, pct } = useGuide();
  const [toc, setToc] = useState(false);
  const cardRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const here = onScreen(step?.screen);
  const rect = useTargetRect(step?.target, here && !toc);
  const [top, setTop] = useState(false);

  // Keep the card off the spotlighted element: move it to the top when they would overlap.
  useLayoutEffect(() => {
    const card = cardRef.current?.getBoundingClientRect();
    if (!rect || !card) return setTop(false);
    const cardTop = innerHeight - card.height - 24;
    const overlap = rect.bottom > cardTop && rect.left < card.right && rect.right > card.left;
    // Only move up when the top band (below the 64 px bar) is clear of the target.
    setTop(overlap && rect.top > card.height + 96);
  }, [rect]);

  // When the step changes from inside the card, keep the focus in the card on the new title.
  useEffect(() => {
    if (cardRef.current?.contains(document.activeElement)) titleRef.current?.focus();
  }, [state.stepId, toc]);

  if (!step) return null;
  const i = ORDER.indexOf(step.id);
  const chapterIdx = CHAPTERS.indexOf(step.chapter);
  const inChapter = step.chapter.steps.findIndex((s) => s.id === step.id);
  const last = i === ORDER.length - 1;

  return (
    <>
      {rect && <Spotlight rect={rect} />}
      <section
        ref={cardRef}
        data-guide-card
        role="dialog"
        aria-modal="false"
        aria-labelledby="guide-title"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            act({ type: 'pause' });
          }
        }}
        className={cx(
          'no-print anim-pop fixed z-[35] flex max-h-[min(70dvh,620px)] flex-col rounded-m border border-line bg-paper shadow-float',
          'inset-x-2 bottom-[76px] md:inset-x-auto md:end-6 md:w-[420px]',
          top ? 'md:top-20 md:bottom-auto' : 'md:bottom-6',
        )}
      >
        <div className="flex items-center gap-1 border-b border-line py-2 ps-4 pe-2">
          <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-2">
            {toc ? 'תוכן המדריך' : `פרק ${chapterIdx + 1} מתוך ${CHAPTERS.length} · ${step.chapter.title}`}
          </span>
          <IconButton size="s" label={toc ? 'חזרה לשלב' : 'תוכן המדריך'} aria-pressed={toc} onClick={() => setToc((t) => !t)}>
            <ListTree className="size-4" />
          </IconButton>
          <IconButton size="s" label="השהה: אפשר להמשיך אחר כך" onClick={() => act({ type: 'pause' })}>
            <Pause className="size-4" />
          </IconButton>
          <IconButton
            size="s"
            label="הסתר את המדריך"
            onClick={() => {
              act({ type: 'hide' });
              toastUndo({ message: 'המדריך הוסתר', description: HIDDEN_NOTE, undo: () => act({ type: 'resume' }), undoneMessage: false });
            }}
          >
            <X className="size-4" />
          </IconButton>
        </div>

        {toc ? (
          <Contents
            titleRef={titleRef}
            onPick={(id) => {
              setToc(false);
              act({ type: 'goto', stepId: id });
            }}
            onRestart={() => {
              setToc(false);
              act({ type: 'reset' });
              act({ type: 'start' });
            }}
          />
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-3" aria-live="polite">
            <h2 ref={titleRef} tabIndex={-1} id="guide-title" className="text-title-s font-semibold outline-none">
              {step.title}
            </h2>
            {step.chapter.steps.length > 1 && (
              <div className="mt-0.5 text-[12px] text-ink-3">
                {inChapter + 1} מתוך {step.chapter.steps.length} בפרק
              </div>
            )}
            <div className="mt-2 space-y-2 text-[14px] leading-relaxed text-ink-2">
              {step.body.map((p, k) => (
                <p key={k}>{p}</p>
              ))}
            </div>
            {step.points && (
              <ul className="mt-2 list-disc space-y-1 ps-5 text-[14px] leading-relaxed text-ink-2 marker:text-line-strong">
                {step.points.map((p, k) => (
                  <li key={k}>{p}</li>
                ))}
              </ul>
            )}
            {step.keys && (
              <dl className="mt-3 space-y-1.5 rounded-s bg-mist px-3 py-2.5 text-[13px]">
                {step.keys.map(([ks, text], k) => (
                  <div key={k} className="flex items-center gap-3">
                    <dt dir="ltr" className="flex shrink-0 gap-1">
                      {ks.map((key, j) => (key === '–' ? <span key={j}>–</span> : <Kbd key={j}>{key}</Kbd>))}
                    </dt>
                    <dd className="text-ink-2">{text}</dd>
                  </div>
                ))}
              </dl>
            )}
            {step.tip && <p className="mt-3 border-s-2 border-bag ps-3 text-[13px] leading-relaxed text-ink-2">{step.tip}</p>}
            {!here && step.screen && (
              <Button className="mt-3" size="s" variant="secondary" onClick={() => goToScreen(step.screen)}>
                עבור למסך «{step.screen.name}»
              </Button>
            )}
            {here && step.target && !rect && step.optional && (
              <p className="mt-3 rounded-s bg-signal-tint px-3 py-2 text-[13px] text-signal">{step.optional}</p>
            )}
          </div>
        )}

        <div className="border-t border-line px-4 pt-2.5 pb-3">
          <div
            className="h-1 overflow-hidden rounded-full bg-mist"
            role="progressbar"
            aria-label="התקדמות במדריך"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
          >
            <div className="h-full rounded-full bg-bag transition-[width] duration-300" style={{ width: `${pct}%` }} />
          </div>
          <div className="mt-2.5 flex items-center gap-2">
            <span className="tnum flex-1 text-[12.5px] text-ink-3">
              שלב {i + 1} מתוך {ORDER.length}
            </span>
            <Button size="s" variant="quiet" icon={<ChevronRight className="size-4" />} disabled={i === 0} onClick={() => act({ type: 'prev' })}>
              הקודם
            </Button>
            <Button size="s" variant="primary" onClick={() => act({ type: 'next' })}>
              {last ? (
                <>
                  <Check className="size-4" aria-hidden />
                  סיום
                </>
              ) : (
                <>
                  הבא
                  <ChevronLeft className="size-4" aria-hidden />
                </>
              )}
            </Button>
          </div>
        </div>
      </section>
    </>
  );
}

function Contents({
  onPick,
  onRestart,
  titleRef,
}: {
  onPick: (stepId: string) => void;
  onRestart: () => void;
  titleRef: RefObject<HTMLHeadingElement | null>;
}) {
  const { state } = useGuide();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
      <h2 ref={titleRef} tabIndex={-1} id="guide-title" className="sr-only">
        תוכן המדריך
      </h2>
      <ChapterList seen={state.seen} current={state.stepId} onPick={onPick} />
      <div className="px-2 pt-2">
        <Button size="s" variant="quiet" onClick={onRestart}>
          התחל מחדש
        </Button>
      </div>
    </div>
  );
}

/** Chapters with how much of each was seen; shared by the card and Settings → מדריך. */
export function ChapterList({ seen, current, onPick }: { seen: string[]; current: string | null; onPick: (stepId: string) => void }) {
  return (
    <ol className="space-y-0.5">
      {CHAPTERS.map((c, n) => {
        const done = c.steps.filter((s) => seen.includes(s.id)).length;
        const all = done === c.steps.length;
        const isCurrent = c.steps.some((s) => s.id === current);
        return (
          <li key={c.id}>
            <button
              type="button"
              onClick={() => onPick(c.steps[0]!.id)}
              aria-current={isCurrent ? 'step' : undefined}
              className={cx(
                'flex w-full items-center gap-3 rounded-s px-3 py-2 text-start hover:bg-mist',
                isCurrent && 'bg-bag-tint/60',
              )}
            >
              <span
                className={cx(
                  'tnum flex size-6 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold',
                  all ? 'bg-bag text-on-accent' : 'bg-mist text-ink-2',
                )}
                aria-hidden
              >
                {all ? <Check className="size-3.5" /> : n + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] font-medium text-ink">{c.title}</span>
                <span className="block truncate text-[12.5px] text-ink-3">{c.summary}</span>
              </span>
              <span className="tnum shrink-0 text-[12px] text-ink-3" aria-label={`${done} מתוך ${c.steps.length} שלבים נצפו`}>
                {done}/{c.steps.length}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** Top-bar button: opens the guide where it stopped (or from the start once finished). */
export function GuideButton() {
  const { state, act } = useGuide();
  if (state.hidden) return null;
  return (
    <IconButton
      label="מדריך למשתמש"
      aria-pressed={state.status === 'running'}
      onClick={() => {
        if (state.status === 'running') act({ type: 'pause' });
        else if (state.status === 'new' || state.status === 'done') act({ type: 'start' });
        else act({ type: 'resume' });
      }}
    >
      <CircleHelp className="size-[18px]" />
    </IconButton>
  );
}
