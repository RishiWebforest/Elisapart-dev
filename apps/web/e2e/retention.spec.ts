// Slice 2f part 3 in a real browser: retention (SA-15). The Super Admin opens the Retention tab next to
// the notification rules, plans a longer period for tasks from next month, sets a hold for a tax audit
// and lifts it again. Nothing is deleted.
import { expect, test } from '@playwright/test';
import { dayFromToday, fixtures, shot, signIn, typedDay } from './helpers';

test('periods from a later day, a hold set and lifted, the note that nothing is deleted yet', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1024 });
  const { admin } = fixtures();
  const tag = Date.now().toString(36).slice(-5);
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/settings/notifications');
  await page.getByRole('link', { name: 'Aufbewahrung' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Aufbewahrung' })).toBeVisible();
  await expect(page.getByText('Noch wird nichts gelöscht oder anonymisiert')).toBeVisible();
  const tasks = page.locator('[data-category="tasks"]');
  await expect(tasks).toContainText('2 Jahre');
  await expect(tasks).toContainText('löschen');
  await expect(page.locator('[data-category="personnel-file"]')).toContainText('anonymisieren');

  // Shorter than the minimum: refused under the field; longer from a later day: shown as planned.
  await tasks.getByRole('button', { name: /^Bearbeiten/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Aufbewahrung bearbeiten' });
  await sheet.getByLabel('Aufbewahrung *').fill('1');
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(sheet.getByText('Mindestens 2 Jahre.')).toBeVisible();
  await sheet.getByLabel('Aufbewahrung *').fill('3');
  await sheet.getByLabel('Gilt ab *').fill(typedDay(dayFromToday(40)));
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(tasks).toContainText(/ab .*: 3 Jahre/);

  // A hold for a tax audit, then lifted with a reason.
  await page.getByRole('button', { name: 'Sperre setzen' }).click();
  const hold = page.getByRole('dialog', { name: 'Sperre setzen' });
  await hold.getByLabel('Aufgaben').check();
  await hold.getByLabel('Grund *').fill(`Betriebsprüfung ${tag}`);
  await shot(page, 'sa15-set-hold');
  await hold.getByRole('button', { name: 'Speichern' }).click();
  const row = page.locator('[data-hold]').filter({ hasText: `Betriebsprüfung ${tag}` });
  await expect(row).toContainText('Aktiv');
  await shot(page, 'sa15');
  await row.getByRole('button', { name: 'Sperre aufheben' }).click();
  const lift = page.getByRole('dialog', { name: 'Sperre aufheben?' });
  await lift.getByLabel('Grund *').fill('Prüfung abgeschlossen');
  await lift.getByRole('button', { name: 'Sperre aufheben' }).click();
  await expect(row).toContainText('Beendet');
  await expect(row).toContainText('Prüfung abgeschlossen');
});
