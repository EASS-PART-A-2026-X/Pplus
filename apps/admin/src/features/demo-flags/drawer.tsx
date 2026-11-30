import * as Sw from '@radix-ui/react-switch';
import { Check, ChevronDown, Copy, Download, RotateCcw, Search, ToggleRight, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { cx } from '@/lib/cx';
import { SCREENS, screenForPath, type FlagId } from './registry';
import { exportConfig, resetFlags, setFlag, useFlagState } from './store';
import type { FlagDef, FlagType, ScreenFlags } from './types';

/*
 * The demo drawer: every proposed change from the UI/UX audit, switchable live. It is a tool for
 * deciding the release, not part of the product: it shows in `npm run dev`, or anywhere with
 * `?demo=1` (remembered; `?demo=0` forgets). Alt+Shift+D opens and closes it.
 */
const DEMO_KEY = 'pplus.demo';
const OPEN_KEY = 'pplus.demo-flags.open';

export function demoEnabled(): boolean {
  try {
    const q = new URLSearchParams(window.location.search).get('demo');
    if (q === '1') localStorage.setItem(DEMO_KEY, '1');
    if (q === '0') localStorage.removeItem(DEMO_KEY);
    return import.meta.env.DEV || localStorage.getItem(DEMO_KEY) === '1';
  } catch {
    return import.meta.env.DEV;
  }
}

const TYPE: Record<FlagType, { label: string; cls: string; dot: string }> = {
  add: { label: 'ADD', cls: 'border-bag/50 bg-bag-tint text-bag', dot: 'bg-bag' },
  remove: { label: 'REMOVE', cls: 'border-danger/45 bg-danger-tint text-danger', dot: 'bg-danger' },
  tweak: { label: 'UI TWEAK', cls: 'border-signal/45 bg-signal-tint text-signal', dot: 'bg-signal' },
};

type Filter = 'all' | 'on' | FlagType;

export function DemoFlagsDrawer() {
  const [enabled] = useState(demoEnabled);
  // With nothing proposed there is nothing to decide: no tab at all.
  const any = (SCREENS as readonly ScreenFlags[]).some((s) => s.flags.length > 0);
  if (!enabled || !any) return null;
  return <Drawer />;
}

function Drawer() {
  const state = useFlagState();
  const { pathname } = useLocation();
  const here = screenForPath(pathname) ?? 'shell';
  const [open, setOpen] = useState(() => {
    try {
      return sessionStorage.getItem(OPEN_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [copied, setCopied] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      sessionStorage.setItem(OPEN_KEY, open ? '1' : '0');
    } catch {
      /* ignore */
    }
  }, [open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && e.code === 'KeyD') {
        e.preventDefault();
        setOpen((o) => !o);
      } else if (e.key === 'Escape' && open && panel.current?.contains(document.activeElement)) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const all = SCREENS as readonly ScreenFlags[];
  const total = all.reduce((n, s) => n + s.flags.length, 0);
  const onCount = all.reduce((n, s) => n + s.flags.filter((f) => state[f.id]).length, 0);

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const keep = (f: FlagDef) =>
      (filter === 'all' || (filter === 'on' ? state[f.id] === true : f.type === filter)) &&
      (!needle || `${f.title} ${f.why} ${f.id}`.toLowerCase().includes(needle));
    const ordered = [...all].sort((a, b) => Number(b.key === here) - Number(a.key === here));
    return ordered.map((s) => ({ screen: s, flags: s.flags.filter(keep) })).filter((g) => g.flags.length > 0);
  }, [all, filter, here, q, state]);

  const copy = async () => {
    const json = exportConfig();
    try {
      await navigator.clipboard.writeText(json);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      download();
    }
  };
  const download = () => {
    const blob = new Blob([exportConfig()], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `pplus-release-flags-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div dir="ltr" lang="en" className="no-print font-sans">
      {/* Collapsed: a tab on the left edge that carries the running tally, so the state is never hidden. */}
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={`Open demo flags (${onCount} of ${total} on)`}
          title="Demo flags (Alt+Shift+D)"
          className="group fixed top-[38%] left-0 z-[70] flex w-7 flex-col items-center gap-1.5 rounded-e-m border border-s-0 border-line-strong bg-ink py-2 text-[13px] font-medium text-paper shadow-float transition-[width] duration-150 hover:w-8 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          <ToggleRight className="size-4" aria-hidden />
          <span className={cx('min-w-5 rounded-full px-1 text-center text-[11.5px] tabular-nums', onCount ? 'bg-bag text-on-accent' : 'bg-paper/15')}>
            {onCount}
          </span>
        </button>
      )}

      {open && (
        <div
          ref={panel}
          role="dialog"
          aria-label="Demo flags"
          className="fixed bottom-0 left-0 top-0 z-[70] flex w-full max-w-[420px] flex-col border-e border-line-strong bg-paper text-ink shadow-float motion-safe:animate-[demo-in_180ms_var(--ease-std)]"
        >
          <header className="border-b border-line px-5 pt-4 pb-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-[17px] font-semibold leading-tight">Release candidates</h2>
                <p className="mt-0.5 text-[13px] text-ink-2">Every switch starts off. Off is today's app.</p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close demo flags"
                className="-me-1.5 grid size-8 place-items-center rounded-s text-ink-2 hover:bg-mist hover:text-ink"
              >
                <X className="size-4" />
              </button>
            </div>
            <Tally state={state} total={total} onCount={onCount} />
            <label className="relative mt-3 block">
              <span className="sr-only">Filter changes</span>
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Filter by title or reason"
                className="h-9 w-full rounded-s border border-line bg-paper ps-8 pe-2 text-[14px] text-ink placeholder:text-ink-3 focus:border-focus focus:outline-none"
              />
            </label>
            <div role="radiogroup" aria-label="Show" className="mt-2 flex flex-wrap gap-1.5">
              {(
                [
                  ['all', 'All'],
                  ['on', 'On'],
                  ['add', 'Add'],
                  ['remove', 'Remove'],
                  ['tweak', 'Tweak'],
                ] as [Filter, string][]
              ).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={filter === v}
                  onClick={() => setFilter(v)}
                  className={cx(
                    'h-7 rounded-full border px-2.5 text-[12.5px]',
                    filter === v ? 'border-ink bg-ink text-paper' : 'border-line text-ink-2 hover:border-line-strong hover:text-ink',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </header>

          <div className="flex-1 overflow-y-auto overscroll-contain">
            {groups.length === 0 && (
              <p className="px-5 py-10 text-center text-[14px] text-ink-2">
                {total === 0 ? 'No changes are registered yet.' : 'Nothing matches. Clear the filter to see every change.'}
              </p>
            )}
            {groups.map(({ screen, flags }) => (
              <ScreenGroup key={screen.key} screen={screen} flags={flags} state={state} current={screen.key === here} />
            ))}
          </div>

          <footer className="flex items-center gap-2 border-t border-line bg-mist px-4 py-3">
            {confirmReset ? (
              <>
                <span className="me-auto text-[13px] text-ink">Turn all {onCount} off?</span>
                <button type="button" onClick={() => setConfirmReset(false)} className={btn}>
                  Keep
                </button>
                <button
                  type="button"
                  onClick={() => {
                    resetFlags();
                    setConfirmReset(false);
                  }}
                  className={cx(btn, 'border-danger text-danger hover:bg-danger-tint')}
                >
                  Reset all
                </button>
              </>
            ) : (
              <>
                <button type="button" disabled={onCount === 0} onClick={() => setConfirmReset(true)} className={cx(btn, 'me-auto')}>
                  <RotateCcw className="size-3.5" aria-hidden />
                  Reset all
                </button>
                <button type="button" onClick={copy} className={btn} aria-live="polite">
                  {copied ? <Check className="size-3.5 text-bag" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
                  {copied ? 'Copied' : 'Export config'}
                </button>
                <button type="button" onClick={download} className={cx(btn, 'px-2')} aria-label="Download config as JSON" title="Download JSON">
                  <Download className="size-3.5" aria-hidden />
                </button>
              </>
            )}
          </footer>
        </div>
      )}
    </div>
  );
}

const btn =
  'inline-flex h-8 items-center gap-1.5 rounded-s border border-control bg-paper px-3 text-[13px] font-medium text-ink hover:bg-mist disabled:border-line disabled:text-ink-3 disabled:hover:bg-paper';

/** One bar, split by type, showing how much of the proposal is switched on. */
function Tally({ state, total, onCount }: { state: Readonly<Record<string, boolean>>; total: number; onCount: number }) {
  const all = (SCREENS as readonly ScreenFlags[]).flatMap((s) => s.flags);
  const by = (t: FlagType) => ({ on: all.filter((f) => f.type === t && state[f.id]).length, of: all.filter((f) => f.type === t).length });
  const parts = (['add', 'remove', 'tweak'] as FlagType[]).map((t) => ({ t, ...by(t) }));
  return (
    <div className="mt-3">
      <div className="flex h-1.5 overflow-hidden rounded-full bg-mist" aria-hidden>
        {parts.map((p) => (
          <span key={p.t} className={cx(TYPE[p.t].dot, 'transition-[width] duration-300')} style={{ width: total ? `${(p.on / total) * 100}%` : 0 }} />
        ))}
      </div>
      <p className="mt-1.5 flex flex-wrap gap-x-3 text-[12.5px] text-ink-2 tabular-nums">
        <span className="font-medium text-ink">
          {onCount} of {total} on
        </span>
        {parts.map((p) => (
          <span key={p.t} className="inline-flex items-center gap-1">
            <span className={cx('size-1.5 rounded-full', TYPE[p.t].dot)} aria-hidden />
            {p.on}/{p.of} {TYPE[p.t].label.toLowerCase()}
          </span>
        ))}
      </p>
    </div>
  );
}

function ScreenGroup({
  screen,
  flags,
  state,
  current,
}: {
  screen: ScreenFlags;
  flags: readonly FlagDef[];
  state: Readonly<Record<string, boolean>>;
  current: boolean;
}) {
  const [shut, setShut] = useState(false);
  const on = flags.filter((f) => state[f.id]).length;
  return (
    <section className="border-b border-line">
      <h3>
        <button
          type="button"
          onClick={() => setShut((s) => !s)}
          aria-expanded={!shut}
          className="sticky top-0 flex w-full items-center gap-2 bg-paper/95 px-5 py-2.5 text-start backdrop-blur hover:bg-mist"
        >
          <ChevronDown className={cx('size-4 text-ink-3 transition-transform', shut && '-rotate-90')} aria-hidden />
          <span className="text-[14px] font-semibold">{screen.name}</span>
          {current && <span className="rounded-full bg-ink px-2 py-px text-[11.5px] font-medium text-paper">This screen</span>}
          <span className="ms-auto text-[12.5px] text-ink-3 tabular-nums">
            {on}/{flags.length}
          </span>
        </button>
      </h3>
      {!shut && (
        <ul className="pb-2">
          {flags.map((f) => (
            <FlagRow key={f.id} flag={f} on={state[f.id] === true} />
          ))}
        </ul>
      )}
    </section>
  );
}

function FlagRow({ flag, on }: { flag: FlagDef; on: boolean }) {
  const t = TYPE[flag.type];
  const id = `demo-${flag.id}`;
  return (
    <li className={cx('relative mx-2 flex gap-3 rounded-m px-3 py-2.5', on && 'bg-mist')}>
      {on && <span className={cx('absolute inset-y-2.5 left-0 w-[3px] rounded-full', t.dot)} aria-hidden />}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={cx('rounded-s border px-1.5 py-px text-[10.5px] font-semibold tracking-[0.02em]', t.cls)}>[{t.label}]</span>
          <label htmlFor={id} className="cursor-pointer text-[14px] font-medium leading-snug text-ink">
            {flag.title}
          </label>
        </div>
        <p className="mt-1 text-[13px] leading-[1.45] text-ink-2">{flag.why}</p>
      </div>
      <Sw.Root
        id={id}
        checked={on}
        onCheckedChange={(v) => setFlag(flag.id as FlagId, v)}
        className="relative mt-0.5 h-6 w-11 shrink-0 rounded-full border border-control bg-mist transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus data-[state=checked]:border-bag data-[state=checked]:bg-bag"
      >
        <Sw.Thumb className="absolute left-[1px] top-[1px] block size-5 rounded-full bg-paper shadow-sm transition-[left] duration-150 data-[state=checked]:left-[21px]" />
      </Sw.Root>
    </li>
  );
}
