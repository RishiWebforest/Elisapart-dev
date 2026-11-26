// SA-11 Notifications & reminders in a real browser (slice 2b part 3): the Super Admin opens "Rules",
// sees the central values, plans a change from a later day (shown as planned, the current values
// stay), and sends a test push that lands on their own Info Board.
import { expect, test } from '@playwright/test';
import { dayFromToday, fixtures, openMore, shot, signIn, typedDay } from './helpers';

test('SA-11: central rules with a later effective date, and the test push', async ({ page }) => {
  const { admin, employee } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await openMore(page);
  await page.getByRole('link', { name: 'Regeln' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Benachrichtigungen & Erinnerungen' })).toBeVisible();
  await expect(page.locator('[data-rule="quiet"]')).toContainText('00:00–06:00 Uhr');
  await expect(page.locator('[data-rule="bundling"]')).toContainText('alle 3 Stunden, ab 06:00 Uhr');
  await expect(page.locator('[data-rule="task"]')).toContainText('08:00 Uhr');
  await shot(page, 'sa11');

  await page.getByRole('button', { name: 'Bearbeiten' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Zweite Erinnerung nach (Stunden)').fill('12');
  const later = dayFromToday(5);
  await sheet.getByLabel('Gültig ab').fill(typedDay(later));
  await sheet.getByLabel('Grund (optional)').fill('Browser-Test');
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText(`Gespeichert. Die neuen Werte gelten ab ${typedDay(later)}.`)).toBeVisible();
  await expect(page.locator('[data-upcoming]')).toContainText(`Änderung ab ${typedDay(later)} geplant`);
  await expect(page.locator('[data-rule="task"]')).toContainText('24 Stunden');

  await page.getByRole('button', { name: 'Test-Push an mich' }).click();
  await expect(page.getByText(/Der Test ist unterwegs/)).toBeVisible();
  await expect(async () => {
    await page.goto('/inbox');
    await expect(page.locator('[data-message]').filter({ hasText: 'Test-Push von Elisapart' }).first()).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });

  // An employee has no "Rules" and gets "no access" by address.
  const other = await page.context().browser()?.newContext({ locale: 'de-DE' });
  if (!other) return;
  const mine = await other.newPage();
  await signIn(mine, employee.email);
  await expect(mine.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await mine.goto('/settings/notifications');
  await expect(mine.getByText(/Kein Zugriff/).first()).toBeVisible();
  await other.close();
});
