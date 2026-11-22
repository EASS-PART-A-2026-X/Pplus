import type { Page } from '@playwright/test';
import { matchPath } from 'react-router';
import { STEPS } from '../../src/features/guide/content';
import { expect, test } from '../fixtures';

// Every test here starts as a first-time visitor (the other specs hide the guide).
test.use({ guide: 'fresh' });

const card = (page: Page) => page.locator('[data-guide-card]');
const pill = (page: Page) => page.getByRole('region', { name: 'מדריך למשתמש בהשהיה' });
const PAUSE = 'השהה: אפשר להמשיך אחר כך';

test.describe('user guide', () => {
  test('first visit offers the tour; starting it opens step 1', async ({ app, page }) => {
    await app.goto('/items');
    const invite = page.getByRole('dialog', { name: 'סיור מודרך במערכת' });
    await expect(invite).toBeVisible();
    await invite.getByRole('button', { name: 'התחל סיור' }).click();
    await expect(card(page).getByRole('heading', { name: 'ברוכים הבאים ל-Pplus' })).toBeVisible();
    await expect(card(page)).toContainText(`שלב 1 מתוך ${STEPS.length}`);
    await expect(page).toHaveURL(/\/warehouse$/);
  });

  test('walks every step: right screen, and the spotlight finds each fixed target', async ({ app, page }) => {
    test.setTimeout(180_000);
    await app.goto('/today');
    await page.getByRole('button', { name: 'התחל סיור' }).click();
    for (const [i, step] of STEPS.entries()) {
      await expect(card(page).getByRole('heading', { name: step.title, exact: true }), step.id).toBeVisible();
      await expect(card(page)).toContainText(`שלב ${i + 1} מתוך ${STEPS.length}`);
      if (step.screen) {
        const screen = step.screen;
        await expect
          .poll(() => screen.match.some((p) => !!matchPath({ path: p, end: true }, new URL(page.url()).pathname)), { message: step.id })
          .toBe(true);
      }
      if (step.target && !step.optional) await expect(page.locator('[data-guide-spotlight]'), step.id).toBeVisible();
      await card(page).getByRole('button', { name: i === STEPS.length - 1 ? 'סיום' : 'הבא' }).click();
    }
    await expect(app.toast('סיימתם את המדריך')).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    await expect(pill(page)).toHaveCount(0);
  });

  test('pause keeps the place across a reload, and continue picks it up', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'התחל סיור' }).click();
    await card(page).getByRole('button', { name: 'הבא' }).click();
    await card(page).getByRole('button', { name: 'הבא' }).click();
    await expect(card(page)).toContainText(`שלב 3 מתוך ${STEPS.length}`);
    await card(page).getByRole('button', { name: PAUSE }).click();
    await expect(card(page)).toHaveCount(0);
    await expect(pill(page)).toContainText('המשך המדריך');

    await page.reload();
    await expect(pill(page)).toContainText(`3/${STEPS.length}`);
    await pill(page).getByRole('button', { name: /המשך המדריך/ }).click();
    await expect(card(page).getByRole('heading', { name: STEPS[2]!.title })).toBeVisible();
  });

  test('Escape in the card pauses; the top-bar button resumes', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'התחל סיור' }).click();
    await card(page).getByRole('button', { name: 'הבא' }).click();
    await card(page).getByRole('button', { name: 'הבא' }).focus();
    await page.keyboard.press('Escape');
    await expect(pill(page)).toBeVisible();
    await page.getByRole('button', { name: 'מדריך למשתמש' }).click();
    await expect(card(page).getByRole('heading', { name: STEPS[1]!.title })).toBeVisible();
  });

  test('the contents list jumps to a chapter and opens its screen', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'התחל סיור' }).click();
    await card(page).getByRole('button', { name: 'תוכן המדריך' }).click();
    await card(page).getByRole('button', { name: /^\d*תנועות/ }).click();
    await expect(card(page).getByRole('heading', { name: 'ספר התנועות' })).toBeVisible();
    await expect(page).toHaveURL(/\/moves$/);
  });

  test('"later" leaves a start pill; hiding it removes the guide until Settings shows it again', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'אחר כך' }).click();
    await expect(pill(page)).toContainText('התחל את המדריך');
    await pill(page).getByRole('button', { name: 'הסתר את המדריך' }).click();
    await expect(app.toast('המדריך הוסתר')).toBeVisible();
    await expect(pill(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'מדריך למשתמש' })).toHaveCount(0);

    await page.reload();
    await expect(page.locator('main#main')).toBeVisible();
    await expect(pill(page)).toHaveCount(0);

    await app.goto('/settings/guide');
    const show = page.getByRole('switch', { name: 'הצג את המדריך' });
    await expect(show).not.toBeChecked();
    await show.click();
    await expect(show).toBeChecked();
    await expect(pill(page)).toBeVisible();
    await expect(page.getByRole('button', { name: 'מדריך למשתמש' })).toBeVisible();
  });

  test('"don’t show" on the invitation hides it; Settings brings the invitation back', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'אל תציג' }).click();
    await expect(page.getByRole('dialog', { name: 'סיור מודרך במערכת' })).toHaveCount(0);
    await app.goto('/settings/guide');
    await page.getByRole('switch', { name: 'הצג את המדריך' }).click();
    await expect(page.getByRole('dialog', { name: 'סיור מודרך במערכת' })).toBeVisible();
  });

  test('Settings shows progress, opens a chapter, and restarts after confirming', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'התחל סיור' }).click();
    await card(page).getByRole('button', { name: 'הבא' }).click();
    await card(page).getByRole('button', { name: PAUSE }).click();

    await app.goto('/settings/guide');
    const section = page.getByRole('region', { name: 'מדריך למשתמש', exact: true });
    await expect(section).toContainText(`עצרתם בשלב 2 מתוך ${STEPS.length}.`);
    await expect(section.getByRole('button', { name: 'המשך מהמקום שעצרתי' })).toBeVisible();

    await section.getByRole('button', { name: 'התחל מחדש' }).click();
    await app.dialog('להתחיל את המדריך מחדש?').getByRole('button', { name: 'התחל מחדש' }).click();
    await expect(card(page)).toContainText(`שלב 1 מתוך ${STEPS.length}`);

    await card(page).getByRole('button', { name: PAUSE }).click();
    await app.goto('/settings/guide');
    await page.getByRole('region', { name: 'מדריך למשתמש', exact: true }).getByRole('button', { name: /^\d*מוצרים/ }).click();
    await expect(page).toHaveURL(/\/items$/);
    await expect(card(page).getByRole('heading', { name: 'חיפוש וסינון' })).toBeVisible();
  });

  test('the open card hides the guide; undo brings it back at the same step', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'התחל סיור' }).click();
    await card(page).getByRole('button', { name: 'הבא' }).click();
    await card(page).getByRole('button', { name: 'הסתר את המדריך' }).click();
    await expect(card(page)).toHaveCount(0);
    await expect(pill(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'מדריך למשתמש' })).toHaveCount(0);
    await app.toast('המדריך הוסתר').getByRole('button', { name: 'בטל' }).click();
    await expect(card(page).getByRole('heading', { name: STEPS[1]!.title })).toBeVisible();

    await card(page).getByRole('button', { name: 'הסתר את המדריך' }).click();
    await page.reload();
    await expect(page.locator('main#main')).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    await app.goto('/settings/guide');
    await page.getByRole('switch', { name: 'הצג את המדריך' }).click();
    await pill(page).getByRole('button', { name: /המשך המדריך/ }).click();
    await expect(card(page).getByRole('heading', { name: STEPS[1]!.title })).toBeVisible();
  });

  test('the command palette opens the guide settings', async ({ app, page }) => {
    await app.goto('/today');
    await page.keyboard.press('Control+K');
    await page.getByRole('dialog').getByRole('combobox').fill('מדריך');
    await page.getByRole('option', { name: /מדריך למשתמש/ }).click();
    await expect(page).toHaveURL(/\/settings\/guide$/);
  });
});
