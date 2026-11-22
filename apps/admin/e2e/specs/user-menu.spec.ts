import { expect, test } from '../fixtures';

test.describe('user menu (G-5) and dark mode (G-9)', () => {
  test('the avatar opens a menu: who, business, settings, shortcuts, guide, theme, sign out', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'תפריט משתמש' }).click();
    const menu = page.getByRole('menu');
    await expect(menu).toContainText('Admin');
    await expect(menu).toContainText('מנהל מערכת');
    await expect(menu).toContainText('חבילה עסקי');
    await expect(menu).toContainText('מצב פיתוח');
    await expect(menu.getByRole('menuitem', { name: 'הגדרות' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: /קיצורי מקלדת/ })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'מדריך למשתמש' })).toBeVisible();
    await expect(menu.getByRole('menuitemradio')).toHaveText(['בהיר', 'כהה', 'לפי המערכת']);
    // No sign-in in AUTH_MODE=dev: the item is there, disabled, and says when it comes.
    const out = menu.getByRole('menuitem', { name: /התנתקות/ });
    await expect(out).toHaveAttribute('aria-disabled', 'true');
    await expect(out).toContainText('מצב session');
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
  });

  test('settings and guide items navigate', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'תפריט משתמש' }).click();
    await page.getByRole('menuitem', { name: 'הגדרות' }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await page.getByRole('button', { name: 'תפריט משתמש' }).click();
    await page.getByRole('menuitem', { name: 'מדריך למשתמש' }).click();
    await expect(page).toHaveURL(/\/settings\/guide$/);
  });

  test('theme follows the system by default', async ({ app, page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await app.goto('/today');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.getByRole('button', { name: 'תפריט משתמש' }).click();
    await expect(page.getByRole('menuitemradio', { name: 'לפי המערכת' })).toHaveAttribute('aria-checked', 'true');
  });

  test('choosing dark switches tokens, keeps the menu open, persists, and fires the theme event', async ({ app, page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await app.goto('/today');
    await page.evaluate(() => {
      (window as unknown as { seen: string[] }).seen = [];
      window.addEventListener('pplus:theme', (e) => (window as unknown as { seen: string[] }).seen.push((e as CustomEvent).detail.theme));
    });
    const bg = () => page.evaluate(() => getComputedStyle(document.querySelector('aside')!).backgroundColor);
    const light = await bg();
    await page.getByRole('button', { name: 'תפריט משתמש' }).click();
    await page.getByRole('menuitemradio', { name: 'כהה' }).click();
    await expect(page.getByRole('menuitemradio', { name: 'כהה' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await bg()).not.toBe(light);
    expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual(['dark']);
    expect(await page.evaluate(() => localStorage.getItem('pplus.theme.v1'))).toBe('dark');
    await page.keyboard.press('Escape');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    // A manual choice beats the system setting.
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.getByRole('button', { name: 'תפריט משתמש' }).click();
    await page.getByRole('menuitemradio', { name: 'בהיר' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  test('dark mode keeps text readable (AA) on the main surfaces', async ({ app, page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await app.goto('/items');
    const worst = await page.evaluate(() => {
      const rgb = (s: string) => (s.match(/[\d.]+/g) ?? []).slice(0, 4).map(Number);
      const W = [0.2126, 0.7152, 0.0722];
      const lum = (c: number[]) =>
        W.reduce((a, w, i) => {
          const v = (c[i] ?? 0) / 255;
          return a + w * (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        }, 0);
      const bgOf = (el: Element | null): number[] => {
        for (let e = el; e; e = e.parentElement) {
          const c = rgb(getComputedStyle(e).backgroundColor);
          if (c.length && (c[3] === undefined || c[3] > 0.9)) return c;
        }
        return [255, 255, 255];
      };
      let min = { ratio: 99, text: '' };
      document.querySelectorAll('main *, aside *, header *').forEach((el) => {
        if (!(el instanceof HTMLElement) || !el.offsetParent) return;
        const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim());
        if (!own || el.closest('.sr-only,[aria-hidden=true]')) return;
        const st = getComputedStyle(el);
        if (st.visibility === 'hidden' || Number(st.opacity) < 0.5) return;
        const a = lum(rgb(st.color));
        const b = lum(bgOf(el));
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        if (ratio < min.ratio) min = { ratio, text: el.textContent!.trim().slice(0, 40) };
      });
      return min;
    });
    expect(worst.ratio, `lowest contrast: "${worst.text}"`).toBeGreaterThanOrEqual(4.5);
  });
});
