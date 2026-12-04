import { ArrowDownToLine, ArrowLeftRight, Boxes, ClipboardCheck, FilePen, Tag, Truck, Undo2, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { DocKind } from '@/api/client';
import { Button, Kbd } from '@/components/ui';
import { DOC_KIND } from '@/lib/labels';
import { NEW_LABEL } from './shared';

type Step = { icon: ReactNode; title: string; body: string };

const REVERSE = (body: string): Step => ({ icon: <Undo2 className="size-[18px]" />, title: 'טעות? תנועה הפוכה', body });

const STEPS: Record<DocKind, Step[]> = {
  receipt: [
    {
      icon: <ArrowDownToLine className="size-[18px]" />,
      title: 'סחורה הגיעה מספק',
      body: 'פתח קבלה, בחר ספק וסרוק או הקלד את המוצרים. מספר תעודת המשלוח יעזור למצוא אותה אחר כך.',
    },
    {
      icon: <FilePen className="size-[18px]" />,
      title: 'טיוטה נשמרת לבד',
      body: 'אפשר לעצור באמצע ולחזור אליה. המלאי לא משתנה עד שלוחצים „רשום קבלה”.',
    },
    REVERSE('קבלה שנרשמה לא נמחקת. מבטלים אותה בתנועה הפוכה, וההיסטוריה נשארת שלמה.'),
  ],
  shipment: [
    {
      icon: <Truck className="size-[18px]" />,
      title: 'סחורה יוצאת ללקוח',
      body: 'פתח משלוח, בחר לקוח והעמס את המוצרים על המשאיות. מספר ההזמנה של הלקוח יעזור למצוא אותו אחר כך.',
    },
    {
      icon: <FilePen className="size-[18px]" />,
      title: 'טיוטה נשמרת לבד',
      body: 'אפשר לעצור באמצע ולחזור אליה. המלאי יורד רק כשלוחצים „רשום משלוח”.',
    },
    REVERSE('משלוח שנרשם לא נמחק. מבטלים אותו בתנועה הפוכה, והסחורה חוזרת למלאי.'),
  ],
  adjustment: [
    {
      icon: <ClipboardCheck className="size-[18px]" />,
      title: 'ספרת ומצאת הפרש',
      body: 'פתח התאמה, בחר את המוצרים ורשום כמה נוסף או חסר. כמות במינוס מורידה מהמלאי.',
    },
    {
      icon: <Tag className="size-[18px]" />,
      title: 'תמיד עם סיבה',
      body: 'פחת, נזק, טעות ספירה… הסיבה נשמרת עם התנועה. את רשימת הסיבות עורכים בהגדרות.',
    },
    REVERSE('התאמה שנרשמה לא נמחקת. מבטלים אותה בתנועה הפוכה, וההיסטוריה נשארת שלמה.'),
  ],
  transfer: [
    {
      icon: <ArrowLeftRight className="size-[18px]" />,
      title: 'ממקום למקום',
      body: 'פתח העברה, בחר מאיפה ולאן, והוסף את המוצרים שזזו.',
    },
    {
      icon: <Boxes className="size-[18px]" />,
      title: 'הסה״כ לא משתנה',
      body: 'העברה מזיזה סחורה בין מדפים או מחסנים. הכמות הכוללת של כל מוצר נשארת כמו שהיא.',
    },
    REVERSE('העברה שנרשמה לא נמחקת. מבטלים אותה בתנועה הפוכה, והסחורה חוזרת למקומה.'),
  ],
};

const NEW_KEY: Record<DocKind, string> = { receipt: 'R', shipment: 'S', adjustment: 'A', transfer: 'T' };

const HIDDEN_KEY = 'pplus.listGuide.hidden.v1';
function readHidden(kind: DocKind): boolean {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '{}');
    return typeof v === 'object' && v !== null && (v as Record<string, unknown>)[kind] === true;
  } catch {
    return false;
  }
}
function writeHidden(kind: DocKind, hidden: boolean) {
  try {
    let all: Record<string, unknown> = {};
    try {
      const v: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '{}');
      if (typeof v === 'object' && v !== null) all = v as Record<string, unknown>;
    } catch {
      /* start fresh */
    }
    localStorage.setItem(HIDDEN_KEY, JSON.stringify({ ...all, [kind]: hidden }));
  } catch {
    /* per-device convenience only */
  }
}

/** Below this many documents a list is "new": the guide fills the page instead of white space. */
export const GUIDE_BELOW = 6;

/**
 * Under a short list (a new business with its first few documents): how this kind of document works, in
 * three steps, and the key that opens a new one from anywhere. It leaves once the list has filled up.
 */
export function ListGuide({ kind }: { kind: DocKind }) {
  const id = `list-guide-${kind}`;
  const [hidden, setHidden] = useState(() => readHidden(kind));
  const set = (v: boolean) => {
    setHidden(v);
    writeHidden(kind, v);
  };
  if (hidden)
    return (
      <div className="mt-4">
        <Button variant="quiet" onClick={() => set(false)}>
          הצג הסבר: איך עובדים עם {DOC_KIND[kind].many}
        </Button>
      </div>
    );
  return (
    <section
      aria-labelledby={id}
      data-testid="list-guide"
      className="mt-8 rounded-l border border-line bg-mist/50 px-5 py-5 md:px-6 md:py-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 id={id} className="text-[15px] font-semibold text-ink">
          איך עובדים עם {DOC_KIND[kind].many}
        </h2>
        <p className="hidden items-center gap-1.5 text-[13px] text-ink-2 md:pointer-fine:flex">
          <Kbd>N</Kbd> ואז <Kbd>{NEW_KEY[kind]}</Kbd> פותח {NEW_LABEL[kind]} מכל מסך
        </p>
        <button
          type="button"
          onClick={() => set(true)}
          aria-label="הסתר את ההסבר"
          className="ms-auto grid size-8 place-items-center rounded-m text-ink-2 hover:bg-mist hover:text-ink"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <ol className="mt-4 grid gap-x-8 gap-y-5 md:grid-cols-3">
        {STEPS[kind].map((s) => (
          <li key={s.title} className="flex gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-full border border-line bg-paper text-bag" aria-hidden>
              {s.icon}
            </span>
            <div className="min-w-0">
              <p className="text-[14px] font-medium text-ink">{s.title}</p>
              <p className="mt-0.5 text-[13.5px] leading-relaxed text-ink-2">{s.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
