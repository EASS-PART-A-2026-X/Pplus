import AxeBuilder from '@axe-core/playwright';
import { expect, ID, test } from '../fixtures';
import { stubAssistant } from '../assistant-stubs';

/* The assistant panel on a desktop: Alt+J, a turn with an approval card, the page behind it refreshing. */
test.describe('assistant panel (desktop)', () => {
  test('Alt+J opens it; send, approve the card, and the item page shows the new stock', async ({ app, api, page }) => {
    const stub = await stubAssistant(page, api);
    await app.goto(`/items/${ID.bag7590}`);
    await expect(page.getByRole('button', { name: /^זמין: 30 קרטונים/ }).first()).toBeVisible();

    await expect(page.getByRole('complementary', { name: 'העוזר' })).toHaveCount(0);
    await page.keyboard.press('Alt+j');
    const panel = page.getByRole('complementary', { name: 'העוזר' });
    await expect(panel).toBeVisible();
    // Anchored to inline-end (the left edge in RTL) and at least 380 px wide.
    const box = (await panel.boundingBox())!;
    expect(box.x).toBe(0);
    expect(box.width).toBeGreaterThanOrEqual(380);
    await expect(panel.getByRole('button', { name: 'מה מתחת למינימום?' })).toBeVisible();
    await expect(panel.getByRole('textbox', { name: 'הודעה לעוזר' })).toBeFocused();

    await panel.getByRole('textbox', { name: 'הודעה לעוזר' }).fill('הורד 2 קרטונים מהפריט הזה');
    await page.keyboard.press('Enter');
    const card = panel.getByRole('group', { name: 'התאמת מלאי: שקית אשפה 75×90 ס״מ' });
    await expect(card).toBeVisible();
    await expect(card).toContainText('30');
    await expect(card).toContainText('28');
    expect(stub.sent[0]!.page).toEqual({ route: `/items/${ID.bag7590}`, entity: 'item', entity_id: ID.bag7590 });

    await page.waitForTimeout(400);
    await page.screenshot({ path: 'test-results/assistant-desktop-card.png' });

    const axe = await new AxeBuilder({ page }).include('[data-assistant-panel]').withTags(['wcag2a', 'wcag2aa']).analyze();
    expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);

    await card.getByRole('button', { name: 'אשר התאמה' }).click();
    await expect(page.getByRole('button', { name: /^זמין: 28 קרטונים/ }).first()).toBeVisible();
    await expect(panel).toContainText('בוצע.');
    expect(stub.actions).toEqual([{ turn: 1, decisions: [{ tool_call_id: 'call-1', approved: true }] }]);

    await page.keyboard.press('Alt+j');
    await expect(page.getByRole('complementary', { name: 'העוזר' })).toHaveCount(0);
  });

  test('the panel survives navigation and keeps the conversation', async ({ app, api, page }) => {
    await stubAssistant(page, api);
    await app.goto('/today');
    await page.getByRole('button', { name: 'העוזר' }).click();
    const panel = page.getByRole('complementary', { name: 'העוזר' });
    await panel.getByRole('textbox', { name: 'הודעה לעוזר' }).fill('שלום');
    await page.keyboard.press('Enter');
    await expect(panel.getByRole('group')).toBeVisible();
    await app.sidebar().getByRole('link', { name: 'מוצרים' }).click();
    await expect(page).toHaveURL(/\/items$/);
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('group')).toBeVisible();
    await expect(panel).toContainText('שלום');
  });

  test('two cards: choose each, then send the decisions together', async ({ app, api, page }) => {
    const stub = await stubAssistant(page, api, { cards: 2 });
    await app.goto('/today');
    await page.keyboard.press('Alt+j');
    const panel = page.getByRole('complementary', { name: 'העוזר' });
    await panel.getByRole('textbox', { name: 'הודעה לעוזר' }).fill('שתי התאמות');
    await page.keyboard.press('Enter');
    await expect(panel.getByRole('button', { name: 'שלח החלטות' })).toBeDisabled();
    await panel.getByRole('button', { name: 'אשר התאמה 1' }).click();
    await panel.getByRole('button', { name: 'בטל' }).nth(1).click();
    await panel.getByRole('button', { name: 'שלח החלטות' }).click();
    await expect(panel).toContainText('בוצע.');
    expect(stub.actions[0]!.decisions).toEqual([
      { tool_call_id: 'call-1', approved: true },
      { tool_call_id: 'call-2', approved: false },
    ]);
  });
});
