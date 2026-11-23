// The language switch in the account menu (rule X-9): the person's own choice is saved with the
// account, the whole page changes, and the choice is still there after signing in again.
import { expect, test } from '@playwright/test';
import { fixtures, signIn } from './helpers';

test('a person switches the portal to English and back to German', async ({ page }) => {
  const { employee } = fixtures();
  await signIn(page, employee.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  try {
    await page.getByRole('button', { name: 'Konto-Menü' }).click();
    await expect(page.getByRole('button', { name: 'Deutsch' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'English' }).click();
    await expect(page.getByRole('heading', { name: /Welcome/ })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Tasks' }).first()).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    // Signed out and in again: the sign-in screen and the portal stay English.
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    await page.locator('#email').fill(employee.email);
    await page.locator('#password').fill('e2e password long enough');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: /Welcome/ })).toBeVisible();

    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('button', { name: 'Deutsch' }).click();
    await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  } finally {
    // The other flows use this account in German, whatever happened above.
    await page.request.patch('/api/v1/account/preferences', { data: { locale: 'de' }, headers: { origin: new URL(page.url()).origin } });
  }
});
