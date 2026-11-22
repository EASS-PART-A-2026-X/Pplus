'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Close, Person } from './icons';

/**
 * Accessibility menu: lets a visitor adjust the display without leaving the page.
 * It complements the site's own conformance (semantic markup, contrast, keyboard) and
 * the accessibility statement; it does not replace them.
 */
type Settings = { size: number; contrast: boolean; links: boolean; font: boolean; spacing: boolean; motion: boolean };
const defaults: Settings = { size: 0, contrast: false, links: false, font: false, spacing: false, motion: false };
const KEY = 'pplus.a11y';
const MAX_SIZE = 3;
const sizeLabels = ['100%', '112%', '125%', '140%'];

const toggles: { key: Exclude<keyof Settings, 'size'>; label: string }[] = [
  { key: 'contrast', label: 'ניגודיות גבוהה' },
  { key: 'links', label: 'הדגשת קישורים' },
  { key: 'font', label: 'גופן קריא' },
  { key: 'spacing', label: 'ריווח טקסט' },
  { key: 'motion', label: 'עצירת אנימציות' },
];

function apply(s: Settings) {
  const root = document.documentElement;
  if (s.size > 0) root.dataset.a11ySize = String(s.size);
  else delete root.dataset.a11ySize;
  for (const { key } of toggles) root.classList.toggle(`a11y-${key}`, s[key]);
}

export function A11yMenu() {
  const [s, setS] = useState<Settings>(defaults);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Settings> | null;
      if (saved) {
        const next = { ...defaults, ...saved, size: Math.min(MAX_SIZE, Math.max(0, Number(saved.size) || 0)) };
        setS(next);
        apply(next);
      }
    } catch {
      /* storage blocked: settings last for this visit only */
    }
  }, []);

  function update(patch: Partial<Settings>) {
    const next = { ...s, ...patch };
    setS(next);
    apply(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }

  const changed = JSON.stringify(s) !== JSON.stringify(defaults);

  return (
    <>
      <button type="button" onClick={() => dialog.current?.showModal()} aria-haspopup="dialog" aria-label="תפריט נגישות" className="no-print fixed start-4 bottom-4 z-30 grid size-13 place-items-center rounded-full bg-ink text-white shadow-float hover:bg-black">
        <Person size={28} />
      </button>

      <dialog
        ref={dialog}
        aria-labelledby="a11y-title"
        onClick={(e) => {
          if (e.target === e.currentTarget) e.currentTarget.close();
        }}
        className="fixed start-4 bottom-4 m-0 w-[min(22rem,calc(100vw-2rem))] max-w-none rounded-m border border-line bg-paper p-0 text-ink shadow-float backdrop:bg-ink/40"
        style={{ insetInlineEnd: 'auto', top: 'auto' }}
      >
        <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto p-5">
          <div className="flex items-center justify-between">
            <h2 id="a11y-title" className="text-title font-semibold">
              נגישות
            </h2>
            <button type="button" onClick={() => dialog.current?.close()} aria-label="סגור את תפריט הנגישות" className="-m-2 grid size-11 place-items-center rounded-s hover:bg-mist">
              <Close />
            </button>
          </div>

          <div className="mt-4 flex items-center justify-between gap-3" role="group" aria-label="גודל טקסט">
            <span className="font-medium">גודל טקסט</span>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => update({ size: s.size - 1 })} disabled={s.size === 0} className="grid size-11 place-items-center rounded-s border border-control text-[1.125rem] font-semibold hover:bg-mist disabled:border-line disabled:text-ink-2">
                <span aria-hidden="true">א−</span>
                <span className="sr-only">הקטן טקסט</span>
              </button>
              <span dir="ltr" className="ltr w-12 text-center" aria-live="polite">
                {sizeLabels[s.size]}
              </span>
              <button type="button" onClick={() => update({ size: s.size + 1 })} disabled={s.size === MAX_SIZE} className="grid size-11 place-items-center rounded-s border border-control text-[1.125rem] font-semibold hover:bg-mist disabled:border-line disabled:text-ink-2">
                <span aria-hidden="true">א+</span>
                <span className="sr-only">הגדל טקסט</span>
              </button>
            </div>
          </div>

          <ul className="mt-4 grid gap-2">
            {toggles.map(({ key, label }) => (
              <li key={key}>
                <button type="button" aria-pressed={s[key]} onClick={() => update({ [key]: !s[key] })} className="flex min-h-11 w-full items-center justify-between rounded-s border border-control px-3 text-start font-medium hover:border-ink aria-pressed:border-bag aria-pressed:bg-bag aria-pressed:text-white">
                  {label}
                  <span className="text-body-s font-normal">{s[key] ? 'פועל' : 'כבוי'}</span>
                </button>
              </li>
            ))}
          </ul>

          <div className="mt-5 flex items-center justify-between gap-3">
            <button type="button" onClick={() => update(defaults)} disabled={!changed} className="btn btn-secondary">
              איפוס
            </button>
            <Link href="/accessibility" onClick={() => dialog.current?.close()} className="font-medium text-bag underline underline-offset-4">
              הצהרת נגישות
            </Link>
          </div>
        </div>
      </dialog>
    </>
  );
}
