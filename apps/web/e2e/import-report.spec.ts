// Slice 2g part 3 in a real browser: the Super Admin imports employee functions from a CSV file with one
// wrong row (ADM-80) and finds the two valid ones in the list; an employee reports a problem with a
// screenshot on the phone (COM-22) and the Super Admin reads it in the Info Board.
import { expect, test } from '@playwright/test';
import { fixtures, shot, signIn } from './helpers';

test('an import of list values: checked row by row, the valid rows imported, the wrong one skipped', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1024 });
  const { admin } = fixtures();
  const tag = Date.now().toString(36).slice(-5);
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/admin/master-data');
  await page.getByRole('link', { name: 'Datenimport' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Datenimport' })).toBeVisible();
  await page.getByLabel('Was importieren? *').selectOption({ label: 'Listenwerte: Funktionen (zentral)' });
  await page.getByLabel('Quelle *').fill(`Excel-Liste Funktionen ${tag}`);
  await page.getByLabel('Datei *').setInputFiles({
    name: `funktionen-${tag}.csv`,
    mimeType: 'text/csv',
    buffer: Buffer.from(`label;label_en\nBankett ${tag};Banqueting ${tag}\n;nur englisch\nSpa ${tag};\n`, 'utf8'),
  });
  await page.getByRole('button', { name: 'Prüfen' }).click();
  const checked = page.locator('[data-import="checked"]');
  await expect(checked).toBeVisible({ timeout: 20_000 });
  await expect(checked).toContainText('1 von 3 Zeilen haben Fehler');
  await expect(checked.locator('[data-row="3"]')).toContainText('Bezeichnung fehlt');
  await shot(page, 'adm80-errors');
  await page.getByRole('button', { name: 'Nur gültige Zeilen übernehmen' }).click();
  await expect(page.locator('[data-import="imported"]')).toContainText('2 Werte', { timeout: 20_000 });
  await shot(page, 'adm80-imported');
  await expect(page.locator('[data-import-row="IMPORTED"]').first()).toContainText(`Excel-Liste Funktionen ${tag}`);

  await page.goto(`/settings/master-data?list=employee-function&q=${tag}`);
  await expect(page.getByText(`Bankett ${tag}`).first()).toBeVisible();
  await expect(page.getByText(`Spa ${tag}`).first()).toBeVisible();
});

test('a problem reported on the phone with a screenshot reaches the Super Admin', async ({ browser }) => {
  const { admin, employee } = fixtures();
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const person = await phone.newPage();
  await signIn(person, employee.email);
  await expect(person.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await person.getByRole('button', { name: 'Konto-Menü' }).click();
  await person.getByRole('button', { name: 'Problem melden' }).click();
  const dialog = person.getByRole('dialog', { name: 'Problem melden' });
  await expect(dialog).toContainText('BereichHome');
  // Too short first: the field says what is wanted.
  await dialog.getByLabel('Was ist passiert? *').fill('leer');
  await dialog.getByRole('button', { name: 'Meldung senden' }).click();
  await expect(dialog.getByText(/mindestens 10 Zeichen/)).toBeVisible();
  await dialog.getByLabel('Was ist passiert? *').fill('Die Kachel mit den nächsten Schichten bleibt leer.');
  await dialog.getByLabel('Bildschirmfoto dieser Seite anhängen').check();
  await expect(dialog.getByRole('img', { name: 'Vorschau des Bildschirmfotos' })).toBeVisible({ timeout: 15_000 });
  await shot(person, 'com22-screenshot');
  await dialog.getByRole('button', { name: 'Meldung senden' }).click();
  const sent = person.getByRole('dialog', { name: 'Meldung gesendet' });
  await expect(sent.getByTestId('report-reference')).toHaveText(/^P-[A-Z0-9]{5}$/);
  const reference = (await sent.getByTestId('report-reference').textContent()) ?? '';
  await shot(person, 'com22-sent');
  await phone.close();

  const desk = await browser.newContext({ viewport: { width: 1440, height: 1024 } });
  const page = await desk.newPage();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await expect(async () => {
    await page.goto('/inbox');
    await expect(page.getByText(`Problem gemeldet (${reference})`)).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  await desk.close();
});
