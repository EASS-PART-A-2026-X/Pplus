import { Users } from 'lucide-react';
import { Chip } from '@/components/ui';

/* ── Users and permissions (SET-2): honest placeholder until R2 ────── */

export function UsersTab() {
  const coming: [string, string][] = [
    ['רשימת משתמשים', 'מי עובד במערכת, באיזה תפקיד ומתי נכנס לאחרונה. משתמש שעזב משביתים, והפעולות שלו נשארות ביומן.'],
    ['הזמנת משתמש', 'הזמנה במייל; המוזמן קובע סיסמה, מפעיל אימות דו-שלבי ומקבל קודי שחזור.'],
    ['תפקידים', 'בעלים: הכול חוץ מיכולות ומשתמשים. מנהל מערכת: הכול, כולל המסך הזה.'],
    ['חיבורים פעילים', 'רשימת המכשירים המחוברים, והתנתקות מכולם בלחיצה.'],
    ['שחזור גישה', 'קוד שחזור, או קישור איפוס חד-פעמי שהמנהל שולח.'],
  ];
  return (
    <section id="users" aria-labelledby="users-h" className="rounded-m border border-line p-5">
      <div className="flex flex-wrap items-center gap-3">
        <Users className="size-5 text-ink-2" aria-hidden />
        <h2 id="users-h" className="text-title-s font-semibold">
          משתמשים והרשאות
        </h2>
        <Chip tone="signal">בקרוב</Chip>
      </div>
      <p className="mt-2 max-w-[60ch] text-[13.5px] text-ink-2">
        כרגע יש משתמש אחד, ומנהל ההתקנה עובד בשמו. כל פעולה כבר נרשמת ביומן עם המשתמש שביצע אותה, כך שכשיתווספו
        משתמשים, ההיסטוריה תהיה מלאה. בשלב הבא יופיעו כאן:
      </p>
      <ul className="mt-4 space-y-3">
        {coming.map(([t, d]) => (
          <li key={t} className="flex items-start gap-3">
            <span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-ink-3" />
            <div>
              <div className="text-[14px] font-medium">{t}</div>
              <div className="text-[13px] text-ink-2">{d}</div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
