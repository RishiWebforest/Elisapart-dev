// Slice 2e part 1 in a real browser (phone viewport): templates (SA-09). The Super Admin makes an
// adjustable central checklist template with three kinds of item, changes it (version 2, the first
// stays readable), then copies it as Potsdam's own on "Hotel settings" → "Templates".
import { expect, test } from '@playwright/test';
import { fixtures, shot, signIn } from './helpers';

test('a central checklist template: made, changed into version 2, copied as a hotel’s own', async ({ page }) => {
  const { admin } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const name = `Wochenbestand Wäsche ${Date.now().toString(36).slice(-5)}`;

  await page.goto('/settings/master-data');
  await page.getByRole('link', { name: 'Vorlagen' }).click();
  await expect(page).toHaveURL(/\/settings\/templates/);
  await page.getByRole('button', { name: 'Vorlage anlegen' }).click();
  const create = page.locator('[data-template-create]');
  await create.getByLabel('Name *').fill(name);
  await create.getByLabel('Alle Hotels, anpassbar').check();
  await create.getByLabel('Titel der Aufgabe *').fill('Wäschebestand prüfen');
  await create.getByLabel('Prüfung erforderlich').check();
  await create.locator('[data-item="1"]').getByLabel('Punkt 1').fill('Regal 1: Handtücher zählen');
  await create.locator('[data-item="1"]').getByLabel('Art').selectOption({ label: 'Zahl' });
  await create.locator('[data-item="1"]').getByLabel('Sollwert').fill('40');
  await create.getByRole('button', { name: 'Punkt hinzufügen' }).click();
  await create.locator('[data-item="2"]').getByLabel('Punkt 2').fill('Regal 3: Halterung geprüft');
  await create.locator('[data-item="2"]').getByLabel('Art').selectOption({ label: 'In Ordnung / Mangel' });
  await create.locator('[data-item="2"]').getByLabel('Foto nötig').check();
  await shot(page, 'sa09-create');
  await page.getByRole('button', { name: 'Anlegen', exact: true }).click();

  const sheet = page.locator('[data-template-sheet]');
  await expect(sheet.locator('[data-content-view]')).toContainText('Regal 1: Handtücher zählen');
  await expect(sheet.locator('[data-content-view]')).toContainText('Sollwert 40');
  await expect(sheet).toContainText('Anpassbar');
  await expect(sheet).toContainText('Version 1');
  // A change of the content is version 2; version 1 stays readable.
  await sheet.getByRole('button', { name: 'Bearbeiten' }).click();
  await page.getByRole('button', { name: 'Punkt hinzufügen' }).click();
  await page.locator('[data-item="3"]').getByLabel('Punkt 3').fill('Liste unterschrieben');
  await page.getByLabel('Was wurde geändert? (optional)').fill('Unterschrift ergänzt');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(sheet).toContainText('Liste unterschrieben');
  await expect(sheet).toContainText('Unterschrift ergänzt');
  await sheet.getByRole('button', { name: /^Version 1 ·/ }).click();
  await expect(sheet).toContainText('Sie sehen Version 1. Aktuell ist Version 2.');
  await expect(sheet.locator('[data-content-view]')).not.toContainText('Liste unterschrieben');
  await shot(page, 'sa09-versions');
  await page.getByRole('button', { name: 'Schließen' }).last().click();
  await expect(page.getByRole('listitem').filter({ hasText: name }).first()).toContainText('v2');

  // As Potsdam's own: "Hotel settings" → "Templates", copy.
  await page.goto('/admin/templates');
  await page.getByRole('listitem').filter({ hasText: name }).first().click();
  await page.locator('[data-template-sheet]').getByRole('button', { name: 'Als eigene Vorlage kopieren' }).click();
  await expect(page.locator('[data-template-sheet]')).toContainText(`Kopie von: ${name}`);
  await expect(page.locator('[data-template-sheet]')).toContainText('Eigene');
});
