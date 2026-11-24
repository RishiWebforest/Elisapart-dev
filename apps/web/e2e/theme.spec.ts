// Light, dark or the system's appearance from the account menu: shown at once, kept on the next page
// and after signing in again, and "System" hands back to the device setting.
import { expect, test } from '@playwright/test';
import { fixtures, PASSWORD, signIn } from './helpers';

test('a person switches the portal to dark, keeps it, and goes back to the system setting', async ({ page }) => {
  const { employee } = fixtures();
  const html = page.locator('html');
  await signIn(page, employee.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  try {
    await expect(html).not.toHaveAttribute('data-theme', /.+/);
    await page.getByRole('button', { name: 'Konto-Menü' }).click();
    await expect(page.getByRole('button', { name: 'System' })).toHaveAttribute('aria-pressed', 'true');
    // Every choice of the menu shows in full on the phone: no word cut off, nothing outside the menu.
    const cut = await page.locator('[role="group"] button').evaluateAll((buttons) =>
      buttons
        .filter((b) => {
          const label = b.querySelector('span') ?? b;
          const menu = b.closest('div.absolute')?.getBoundingClientRect();
          const box = b.getBoundingClientRect();
          return label.scrollWidth > label.clientWidth || (menu !== undefined && box.right > menu.right);
        })
        .map((b) => b.textContent),
    );
    expect(cut).toEqual([]);
    const saved = page.waitForResponse((r) => r.url().endsWith('/api/v1/account/preferences') && r.ok());
    await page.getByRole('button', { name: 'Dunkel' }).click();
    await saved;
    await expect(html).toHaveAttribute('data-theme', 'dark');

    // The next page is dark from the first paint, also after signing out and in again.
    await page.goto('/tasks');
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await page.getByRole('button', { name: 'Konto-Menü' }).click();
    await page.getByRole('button', { name: 'Abmelden' }).click();
    await expect(page.getByRole('button', { name: 'Anmelden', exact: true })).toBeVisible();
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await signIn(page, employee.email, PASSWORD);
    await expect(html).toHaveAttribute('data-theme', 'dark');

    await page.getByRole('button', { name: 'Konto-Menü' }).click();
    await page.getByRole('button', { name: 'Hell' }).click();
    await expect(html).toHaveAttribute('data-theme', 'light');
    await page.getByRole('button', { name: 'System' }).click();
    await expect(html).not.toHaveAttribute('data-theme', /.+/);
  } finally {
    // The other flows use this account with the system setting, whatever happened above.
    await page.request.patch('/api/v1/account/preferences', { data: { theme: 'SYSTEM' }, headers: { origin: new URL(page.url()).origin } });
  }
});
