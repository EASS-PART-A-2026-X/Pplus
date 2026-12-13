/** Hebrew copy of the assistant panel (Task 16 brief; the codes are the backend's, see Appendix C). */

export const PROMPTS = [
  'כמה יחידות יש במלאי מהפריט הזה?',
  'מה מתחת למינימום?',
  'תכין קבלה מהספק הרגיל לפריטים שמתחת למינימום',
] as const;

export const LOADING_MODEL = 'המודל נטען… (בפעם הראשונה זה עשוי לקחת עד 20 שניות)';
/** Shown when no event arrives within this long after a turn starts. */
export const LOADING_AFTER_MS = 3000;

/** Status line while the turn waits for a free model slot; `position` 1 is next. */
export const queuedText = (position: number) => `ממתין בתור (מקום ${position})`;

export const SUPERSEDED = 'בוטל — נשלחה הודעה חדשה';
export const EXECUTING = 'הפעולה בביצוע';
export const EXECUTING_LABEL = 'מבצע…';
export const UNKNOWN = 'לא ידוע אם בוצע';
export const UNKNOWN_HELP = 'הפעולה אושרה אך לא התקבלה תשובה לפני שפג תוקפה, וייתכן שהיא בוצעה. בדקו במסך הרלוונטי לפני שמבקשים אותה שוב.';
export const FAILED = 'הפעולה לא בוצעה';
export const FAILED_HELP = 'אפשר לבקש מהעוזר להציע אותה שוב.';

export const STOP = 'עצור';
export const STOP_FAILED = 'לא ניתן היה לעצור את התשובה. היא תסתיים בעצמה.';
export const STOP_LABEL = 'עצור את התשובה';

export const FEEDBACK_GROUP = 'דירוג התשובה';
export const THUMB_UP = 'תשובה מועילה';
export const THUMB_DOWN = 'תשובה לא מועילה';
export const FEEDBACK_COMMENT = 'הערה על התשובה';
export const FEEDBACK_ADD_COMMENT = 'הוסיפו הערה';
export const FEEDBACK_EDIT_COMMENT = 'ערכו הערה';
export const FEEDBACK_SAVE = 'שמור הערה';
export const FEEDBACK_SAVED = 'הדירוג נשמר';
export const FEEDBACK_FAILED = 'שמירת הדירוג נכשלה. נסו שוב.';

export const DELETE_CONVERSATION = 'מחק שיחה';
export const DELETE_ASK = 'למחוק את השיחה? ההודעות יימחקו לצמיתות ואי אפשר לשחזר אותן.';
export const DELETE_CONFIRM = 'מחק לצמיתות';
export const DELETE_CANCEL = 'ביטול';
export const DELETE_BUSY = 'לא ניתן למחוק בזמן שהעוזר עונה או מבצע פעולה. נסו שוב בעוד רגע.';
export const DELETE_FAILED = 'מחיקת השיחה נכשלה. נסו שוב.';

export const TEST_MODE = 'מצב בדיקה';
export const TEST_MODE_HELP = 'העוזר פועל עם מודל בדיקה: התשובות אינן אמיתיות.';
export const LAPSED = 'הפעולה לא הושלמה. אפשר לאשר שוב.';

const ERRORS: Record<string, string> = {
  'assistant.unavailable': 'העוזר אינו זמין כרגע. שאר המערכת פועלת כרגיל.',
  'assistant.model_unavailable': 'המודל המקומי אינו פועל. הפעילו את Ollama ונסו שוב.',
  'assistant.action_expired': 'פג תוקף הפעולה. בקשו שוב.',
  'assistant.busy': 'העוזר עסוק בבקשות אחרות. נסו שוב בעוד רגע.',
  'assistant.model_mismatch': 'המודל אינו הגרסה המאושרת והעוזר מושבת. פנו למנהל המערכת.',
  'assistant.daily_limit': 'הגעתם למכסת השיחות היומית.',
  'assistant.turn_in_progress': 'העוזר עדיין עובד על הבקשה הקודמת. נסו שוב בעוד רגע.',
  'assistant.network': 'החיבור לעוזר נקטע. נסו שוב.',
};

const GENERIC = 'העוזר לא הצליח לענות. נסו שוב.';

/** A known code has our copy; an unknown one shows the server's own Hebrew message when it sent one. */
export function errorText(code: string, messageHe?: string): string {
  return ERRORS[code] ?? messageHe ?? GENERIC;
}

/** Errors where sending the same message again can help. */
export const RETRYABLE = new Set([
  'assistant.unavailable',
  'assistant.model_unavailable',
  'assistant.busy',
  'assistant.turn_in_progress',
  'assistant.network',
]);
