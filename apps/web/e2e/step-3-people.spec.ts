// Review 05 fixes, F-41: build step 3 as the people it is for see it, not as the Super Admin. A person reads
// the documents marked for them under "My documents" and never an internal one; a person back from a
// representation reads the return summary before any other page; a substitute finds the person's open task
// on Home and takes it over. The people are made by `global-setup.ts` (`step3`).
import { expect, test } from '@playwright/test';
import { dayFromToday, fixtures, pick, signIn, typedDay } from './helpers';

test('My documents: the document marked for the person, not the internal one', async ({ page }) => {
  await signIn(page, fixtures().step3.laura);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/documents');
  await expect(page.getByText('Arbeitsvertrag-Laura.pdf')).toBeVisible();
  await expect(page.getByText('Interne-Notiz-Laura.pdf')).toHaveCount(0);
});

test('the return summary comes before any other page until it is confirmed', async ({ page }) => {
  await signIn(page, fixtures().step3.paul);
  await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible();
  await expect(page.getByText('Lieferung prüfen')).toBeVisible();
  // Review 06, F-17 and review 07, F-05: a click in the menu (a page change inside the app, not a new load)
  // leads back as well. The check waits for the Info Board's own request to come back, so it cannot pass on
  // the summary still shown from before the click.
  const answered = page.waitForResponse((response) => new URL(response.url()).pathname === '/inbox');
  await page
    .getByRole('link', { name: /ungelesene Mitteilung/ })
    .first()
    .click();
  await answered;
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { level: 1, name: 'Info Board' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible();
  // Another page leads back to the summary while it waits.
  await page.goto('/inbox');
  await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible();
  await page.getByRole('button', { name: 'Gelesen, weiter' }).click();
  await expect(page.getByRole('heading', { name: /Willkommen, / })).toBeVisible();
  await page.goto('/inbox');
  await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toHaveCount(0);
});

test("the substitute's Home: the person's open task, taken over", async ({ page }) => {
  await signIn(page, fixtures().step3.nina);
  await expect(page.getByText('Angebot einholen')).toBeVisible();
  const taken = page.waitForResponse((r) => r.url().includes('/take-over') && r.ok());
  await page.getByRole('button', { name: 'Übernehmen' }).first().click();
  await taken;
  // Now the substitute's own task (due later: under "upcoming").
  await page.goto('/tasks?tab=upcoming');
  await expect(page.getByText('Angebot einholen')).toBeVisible();
});

test('a hotel director sets a department head; the access rights wait for rights management (review 06, F-01)', async ({ page }) => {
  await signIn(page, fixtures().step3.hanna);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/admin/employees?tab=departments');
  const row = page.getByRole('listitem').filter({ hasText: 'Empfang' });
  await row.getByRole('button', { name: 'Leitung festlegen' }).click();
  const sheet = page.getByRole('dialog', { name: 'Leitung festlegen' });
  await pick(page, sheet.getByLabel('Person *'), 'Henrik Kopf');
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Henrik Kopf leitet jetzt die Abteilung' })).toContainText(
    'Wer in diesem Hotel die Rechte verwaltet, wurde gebeten',
  );
  await expect(row.locator('[data-department-head]')).toContainText('Henrik Kopf');
});

test('a running representation is extended within the set days, not beyond (review 06, F-15)', async ({ page }) => {
  const { admin, step3 } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto(`/admin/employees/${step3.olafEmployee}?tab=representation`);
  const row = page.locator('[data-representation-row]').filter({ hasText: 'Nina Vertretung' });
  await row.getByRole('button', { name: 'Verlängern' }).click();
  const sheet = page.getByRole('dialog', { name: 'Verlängern' });
  // Beyond the set days from the start: refused next to the field.
  await sheet.getByLabel('Neues Ende *').fill(typedDay(dayFromToday(90)));
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(sheet.getByText('Länger, als die Einstellungen ab Beginn erlauben.')).toBeVisible();
  const later = typedDay(dayFromToday(40));
  await sheet.getByLabel('Neues Ende *').fill(later);
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(sheet).toBeHidden();
  // The row shows the moment it ends: the start of the day after the last day.
  await expect(row).toContainText(typedDay(dayFromToday(41)));
});

test('someone with the user list but not support access gets "no access" on Support access (review 06, F-20)', async ({ page }) => {
  await signIn(page, fixtures().step3.uwe);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const response = await page.goto('/settings/support');
  expect(response?.status()).toBe(403);
  await expect(page.getByRole('heading', { name: 'Kein Zugriff' })).toBeVisible();
  // The other pages under Users & Rights answer by the same rule: shown, or "no access"; never "not found".
  for (const path of ['/settings/roles', '/settings/group']) expect((await page.goto(path))?.status(), path).not.toBe(404);
});
