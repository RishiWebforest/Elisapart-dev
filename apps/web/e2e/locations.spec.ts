// Build step 4 in a real browser (ADM-59, ADM-60): a hotel's apartments and areas, a pinned note, out of use.
import { expect, test } from '@playwright/test';
import { fixtures, pick, shot, signIn } from './helpers';

test('apartments and areas: added, a pinned note, out of use and back', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1024 });
  const { admin, hotel } = fixtures();
  const tag = Date.now().toString(36).slice(-4);
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const switcher = page.getByLabel('Hotel wechseln');
  if (await switcher.count()) {
    const switched = page.waitForResponse((r) => r.url().includes('/session/active-unit') && r.ok());
    await switcher.selectOption(hotel);
    await switched;
  }
  await page.getByRole('link', { name: 'Apartments & Bereiche' }).first().click();
  await expect(page.getByRole('heading', { name: 'Apartments & Bereiche', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Apartment anlegen' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Apartmentnummer *').fill(`7.${tag}`);
  await sheet.getByLabel('Etage', { exact: true }).fill('7. OG');
  await sheet.getByLabel('Kategorie').fill('Studio');
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  const row = page.locator(`[data-location="7.${tag}"]`);
  await expect(row).toBeVisible();
  // The same number again is refused in plain words.
  await page.getByRole('button', { name: 'Apartment anlegen' }).click();
  await sheet.getByLabel('Apartmentnummer *').fill(`7.${tag}`);
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(sheet.getByText('Diese Apartmentnummer existiert in diesem Hotel.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Abbrechen' }).click();
  await shot(page, 'adm59');

  // ADM-60: a pinned note, shown on the list.
  await row.getByRole('link', { name: `7.${tag}` }).click();
  await expect(page.getByRole('heading', { name: `Apartment 7.${tag}` })).toBeVisible();
  await page.getByRole('button', { name: 'Notiz hinzufügen' }).click();
  await page.getByRole('dialog').getByLabel('Notiz *').fill('Abfluss im Bad langsam, bekannt');
  await page.getByRole('dialog').getByLabel('In der Liste anzeigen (anheften)').check();
  await page.getByRole('dialog').getByRole('button', { name: 'Speichern' }).click();
  await expect(page.locator('[data-location-notes]').getByText('Abfluss im Bad langsam, bekannt')).toBeVisible();
  await shot(page, 'adm60');
  await page.getByRole('link', { name: 'Apartments & Bereiche' }).first().click();
  await expect(row.getByText('Abfluss im Bad langsam, bekannt')).toBeVisible();

  // An area with its type.
  await page.getByRole('link', { name: 'Bereiche', exact: true }).click();
  await page.getByRole('button', { name: 'Bereich anlegen' }).click();
  await sheet.getByLabel('Name *').fill(`Technikraum ${tag}`);
  await pick(page, sheet.getByLabel('Bereichsart *'), 'Technikraum');
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  const area = page.locator(`[data-location="Technikraum ${tag}"]`);
  await expect(area).toBeVisible();

  // Out of use: gone from the list, back with "also show".
  await area.getByRole('button', { name: 'Außer Betrieb nehmen' }).click();
  await expect(area).toHaveCount(0);
  // The choice is part of the address, so the list can be linked.
  await page.getByLabel('Auch außer Betrieb genommene zeigen').click();
  await expect(page).toHaveURL(/inactive=1/);
  await expect(area.getByText('Außer Betrieb', { exact: true })).toBeVisible();
  await area.getByRole('button', { name: 'Wieder in Betrieb' }).click();
  await expect(area.getByText('Außer Betrieb', { exact: true })).toHaveCount(0);
});
