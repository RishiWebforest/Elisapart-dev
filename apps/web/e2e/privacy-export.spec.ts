// Slice 2g part 2 in a real browser: a person asks for their data on My data & privacy (COM-21) on the
// phone; the Super Admin opens the person's data export (SA-24), makes the export for that request,
// downloads the ZIP and marks the request answered; the person sees it answered.
import { expect, test } from '@playwright/test';
import { fixtures, shot, signIn } from './helpers';

test('asked on the phone, exported and downloaded by the Super Admin, answered', async ({ browser }) => {
  const { admin, employee } = fixtures();
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const person = await phone.newPage();
  await signIn(person, employee.email);
  await expect(person.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await person.getByRole('button', { name: 'Konto-Menü' }).click();
  await person.getByRole('link', { name: /Meine Daten & Datenschutz/ }).click();
  await expect(person.getByRole('heading', { level: 1, name: 'Meine Daten & Datenschutz' })).toBeVisible();
  await expect(person.getByText(employee.email)).toBeVisible();
  await person.getByRole('button', { name: 'Datenauskunft anfragen' }).click();
  await expect(person.getByText('Deine Anfrage ist eingegangen')).toBeVisible();
  await shot(person, 'com21-requested');

  const desk = await browser.newContext({ viewport: { width: 1440, height: 1024 }, acceptDownloads: true });
  const page = await desk.newPage();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto(`/settings/users/${employee.id}/rights`);
  await page.getByRole('link', { name: 'Datenexport' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Datenexport für eine Person' })).toBeVisible();
  await expect(page.locator('[data-request="OPEN"]')).toContainText('Im Portal angefragt');
  await expect(page.getByLabel(/Für die offene Anfrage vom/)).toBeChecked();
  await page.getByRole('button', { name: 'Export erstellen' }).click();
  const ready = page.locator('[data-export="ready"]');
  await expect(ready).toBeVisible({ timeout: 30_000 });
  await shot(page, 'sa24-ready');
  const [download] = await Promise.all([page.waitForEvent('download'), ready.getByRole('link', { name: 'Herunterladen' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^datenexport-.*\.zip$/);

  await page.locator('[data-request="OPEN"]').getByRole('button', { name: 'Als beantwortet markieren' }).click();
  const sheet = page.getByRole('dialog', { name: 'Als beantwortet markieren' });
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.locator('[data-request="ANSWERED"]')).toContainText('beantwortet am');

  await person.reload();
  await expect(person.getByText('Deine Anfrage ist beantwortet')).toBeVisible();
  await phone.close();
  await desk.close();
});
