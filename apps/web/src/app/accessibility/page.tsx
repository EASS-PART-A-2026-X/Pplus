import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { site, telHref } from '@/content/site';
import { whatsappUrl } from '@/lib/lead';

export const metadata: Metadata = { title: 'הצהרת נגישות', alternates: { canonical: '/accessibility' } };

/**
 * Accessibility statement. Regulation 35ה asks for: what was made accessible, a way to
 * report a gap or demand a fix (35א(ד): a fix within 60 days, with an alternative way to
 * get the service meanwhile), and the coordinator's details where one is required.
 */
function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-title font-semibold">{title}</h2>
      {children}
    </section>
  );
}

const Ltr = ({ children }: { children: ReactNode }) => (
  <span dir="ltr" className="ltr">
    {children}
  </span>
);

const link = 'font-medium text-bag underline underline-offset-4';

export default function AccessibilityPage() {
  const a = site.accessibility;
  const mailto = `mailto:${site.email}?subject=${encodeURIComponent('פנייה בנושא נגישות האתר')}`;

  return (
    <div className="wrap py-10 lg:py-16">
      <div className="max-w-[64ch] space-y-8">
        <h1 className="display-l">הצהרת נגישות</h1>

        <Part title="נגישות האתר">
          <p>
            {site.legalName} פועלת כדי שהאתר יהיה נגיש לכל אדם, כולל אנשים עם מוגבלות. האתר הותאם לתקן הישראלי ת״י 5568 ברמה AA, לפי תקנות שוויון זכויות לאנשים עם מוגבלות (התאמות נגישות לשירות), ולהנחיות <Ltr>WCAG 2.1</Ltr> ברמה AA.
          </p>
          <ul className="list-disc space-y-1.5 ps-6">
            <li>אפשר להפעיל את כל האתר מהמקלדת, וסימון המיקוד נראה תמיד.</li>
            <li>הכותרות, הטפסים והכפתורים מסומנים לקוראי מסך.</li>
            <li>ניגודיות הטקסט היא 4.5:1 לפחות.</li>
            <li>אפשר להגדיל את התצוגה עד 400% בלי גלילה הצידה.</li>
            <li>האתר מכבד את ההגדרה ״הפחתת תנועה״ במכשיר.</li>
          </ul>
        </Part>

        <Part title="תפריט הנגישות">
          <p>בפינת המסך יש כפתור נגישות. אפשר להגדיל בו את הטקסט, להגביר ניגודיות, להדגיש קישורים, לעבור לגופן קריא, להרחיב ריווח ולעצור אנימציות. ההגדרות נשמרות במכשיר שלכם.</p>
        </Part>

        <Part title="מה נבדק">
          <p>
            בתאריך <Ltr>{a.checked}</Ltr> נבדק האתר בבדיקה אוטומטית לפי <Ltr>WCAG 2.1 AA</Ltr>, בניווט מקלדת, בהגדלה ל-200% ובתצוגה ברוחב 320 פיקסלים. לא ידועות לנו כרגע מגבלות נגישות באתר. האתר עדיין לא נבדק על ידי מומחה נגישות חיצוני.
          </p>
        </Part>

        <Part title="נגישות המקום">
          <p>{a.premises}</p>
        </Part>

        <Part title="נתקלתם בבעיה? פנו אלינו">
          <p>אם חלק באתר אינו נגיש לכם, או שאתם מעדיפים לקבל את השירות בדרך אחרת, ספרו לנו. כדאי לכתוב באיזה חלק באתר מדובר, מה ניסיתם לעשות, ובאיזו טכנולוגיה מסייעת השתמשתם, אם בכלל.</p>
          <ul className="space-y-1.5">
            {a.coordinator ? <li>אחראי/ת הנגישות: {a.coordinator}</li> : null}
            <li>
              טלפון:{' '}
              <a href={telHref(site.phone)} className={link}>
                <Ltr>{site.phone}</Ltr>
              </a>
            </li>
            <li>
              אימייל:{' '}
              <a href={mailto} className={link}>
                <Ltr>{site.email}</Ltr>
              </a>
            </li>
            <li>
              וואטסאפ:{' '}
              <a href={whatsappUrl('שלום, אני פונה בנושא נגישות האתר.')} target="_blank" rel="noopener noreferrer" className={link}>
                שלחו הודעה<span className="sr-only"> (נפתח בחלון חדש)</span>
              </a>
            </li>
            <li>כתובת: {site.address}</li>
          </ul>
          <p>נאשר שקיבלנו את הפנייה ונתקן את הבעיה תוך 60 ימים לכל המאוחר. עד שהיא תתוקן, נספק לכם את השירות בטלפון, בוואטסאפ או במייל.</p>
        </Part>

        <p className="text-body-s text-ink-2">
          ההצהרה עודכנה בתאריך <Ltr>{a.updated}</Ltr>.
        </p>

        <a href="/" className="btn btn-secondary">
          חזרה לדף הבית
        </a>
      </div>
    </div>
  );
}
