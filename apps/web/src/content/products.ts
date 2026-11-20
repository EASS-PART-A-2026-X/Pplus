import type { ImageKey } from '../lib/images.ts';

/**
 * Keeps a size like 75×90 left-to-right inside Hebrew text. Without the isolate the
 * bidi algorithm displays it as 90×75 (docs/design/00-design-system.md §3).
 */
const ltr = (s: string) => `⁦${s}⁩`;

export type ProductFamily = { id: string; name: string; line: string; image: ImageKey };

/** What the business makes, ordered by what institutional buyers ask for first. */
export const products: ProductFamily[] = [
  { id: 'trash', name: 'שקיות אשפה', line: `בגלילים או בחבילות. ${ltr('50×50')}, ${ltr('50×70')}, ${ltr('75×90')} ועוד.`, image: 'trash.jpg' },
  { id: 'dog', name: 'שקיות לצואת כלבים', line: 'במידה של מתקני העירייה. חלקות או מודפסות.', image: 'dog.jpg' },
  { id: 'poly', name: 'שקיות פוליאתילן', line: 'חזקות ואטומות. למטבחים תעשייתיים ולמפעלי מזון.', image: 'poly.jpg' },
  { id: 'food', name: 'שקיות להקפאה ולמזון', line: 'גם להקפאה עמוקה, עד מינוס 18 מעלות.', image: 'food.jpg' },
  { id: 'sheets', name: 'יריעות ושרוולים', line: 'מ-20 עד 150 מיקרון. לכיסוי, לחממות ולחקלאות.', image: 'sheets.jpg' },
  { id: 'crates', name: 'שקיות לארגזים', line: 'פתח רחב, במידות הארגז או הקרטון.', image: 'crates.jpg' },
  { id: 'perforated', name: 'גלילים עם פרפורציה', line: 'גלילים ודפים למזון, למכבסות ולעיטוף.', image: 'perforated.jpg' },
  { id: 'printed', name: 'שקיות מודפסות', line: 'צד אחד או שניים, עד שלושה צבעים.', image: 'printed.jpg' },
  { id: 'drawstring', name: 'שקיות שרוך', line: 'בכל מידה, עם הדפסה או בלי.', image: 'drawstring.jpg' },
  { id: 'vest', name: 'שקיות גופייה', line: 'חזקות, לכל מטרה. הדפסה עד שלושה צבעים.', image: 'vest.jpg' },
  { id: 'deli', name: 'שקיות למעדנייה', line: 'דקות ואיכותיות, ארוזות בקרטונים.', image: 'deli.jpg' },
  { id: 'tablecloth', name: 'מפות שולחן', line: 'צבעוניות או שקופות, בכל גודל.', image: 'tablecloth.jpg' },
];

export const customers = ['עיריות ורשויות', 'חברות גינון וניקיון', 'מפעלי מזון', 'קייטרינג', 'מכבסות', 'אולמות אירועים', 'מפעלים'];
