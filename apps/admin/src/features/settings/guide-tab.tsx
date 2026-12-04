import { Play, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/overlay';
import { ORDER } from '@/features/guide/content';
import { ChapterList, useGuide } from '@/features/guide/guide';
import { Button } from '@/components/ui';
import { fmtNum } from '@/lib/format';
import { Toggle, TabHeader } from './shared';

/* ── User guide: show / hide, progress, jump to a chapter, restart ─── */

export function GuideTab() {
  const { state, act, pct } = useGuide();
  const [confirmReset, setConfirmReset] = useState(false);
  const shown = !state.hidden;
  const at = state.stepId ? ORDER.indexOf(state.stepId) + 1 : 0;
  const started = state.seen.length > 0;
  const status =
    state.status === 'done'
      ? 'סיימתם את המדריך.'
      : started
        ? `עצרתם בשלב ${at} מתוך ${ORDER.length}.`
        : 'עוד לא התחלתם.';
  return (
    <section id="guide" aria-label="מדריך למשתמש" className="space-y-6">
      <TabHeader title="מדריך למשתמש" text="סיור מודרך בכל מסך, צעד אחר צעד. הדף נשאר פעיל בזמן הסיור, ואפשר לעצור ולהמשיך מאותו מקום." />
      <div className="rounded-m border border-line p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 className="text-[15px] font-semibold">התקדמות</h3>
            <p className="mt-1 text-[13.5px] text-ink-2">{status}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              icon={<Play className="size-4" />}
              onClick={() => act({ type: started && state.status !== 'done' ? 'resume' : 'start' })}
            >
              {started && state.status !== 'done' ? 'המשך מהמקום שעצרתי' : 'התחל את המדריך'}
            </Button>
            {started && (
              <Button variant="quiet" icon={<RotateCcw className="size-4" />} onClick={() => setConfirmReset(true)}>
                התחל מחדש
              </Button>
            )}
          </div>
        </div>
        <div className="mt-4 flex items-center gap-3">
          <div
            className="h-1.5 flex-1 overflow-hidden rounded-full bg-mist"
            role="progressbar"
            aria-label="התקדמות במדריך"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
          >
            <div className="h-full rounded-full bg-bag" style={{ width: `${pct}%` }} />
          </div>
          <span className="tnum text-[12.5px] text-ink-2">{fmtNum(pct)}%</span>
        </div>
      </div>

      <ul className="rounded-m border border-line">
        <li className="flex items-start gap-3.5 px-4 py-3.5">
          <div className="min-w-0 flex-1">
            <label htmlFor="guide-shown" className="block cursor-pointer text-[14.5px] font-medium">
              הצג את המדריך
            </label>
            <div className="text-[13px] text-ink-2">
              כשדלוק: כפתור המדריך בראש המסך, והצעה להמשיך כשהמדריך בהשהיה. כיבוי מסתיר בלבד, וההתקדמות נשמרת. ההגדרה נשמרת במכשיר הזה.
            </div>
          </div>
          <div className="mt-1">
            <Toggle id="guide-shown" label="הצג את המדריך" checked={shown} onChange={(v) => act({ type: v ? 'show' : 'hide' })} />
          </div>
        </li>
      </ul>

      <div>
        <h3 className="mb-1 text-[15px] font-semibold">פרקים</h3>
        <p className="mb-3 text-[13px] text-ink-2">לחיצה על פרק פותחת את המדריך בתחילתו ומעבירה למסך שלו.</p>
        <div className="rounded-m border border-line p-1">
          <ChapterList seen={state.seen} current={state.stepId} onPick={(id) => act({ type: 'start', stepId: id })} />
        </div>
      </div>

      <ConfirmDialog
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title="להתחיל את המדריך מחדש?"
        body="סימוני ההתקדמות יימחקו והמדריך ייפתח בשלב הראשון."
        confirm="התחל מחדש"
        onConfirm={() => {
          setConfirmReset(false);
          act({ type: 'reset' });
          act({ type: 'start' });
        }}
      />
    </section>
  );
}
