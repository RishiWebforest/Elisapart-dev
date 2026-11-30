// Slice 2g part 1 in a real browser: the Languages tab of Master data (SA-23) and My profile (COM-20).
// The Super Admin adds a language, which starts switched off, and looks at the right-to-left preview;
// an employee switches on larger text on the phone, and it is still on after signing in elsewhere.
import { expect, test } from '@playwright/test';
import { fixtures, ownerQuery, PASSWORD, shot, signIn } from './helpers';

test('a new language starts switched off at 0 %; the right-to-left preview is mirrored', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1024 });
  const { admin } = fixtures();
  const code = `x${Date.now()
    .toString(36)
    .slice(-2)
    .replace(/[^a-z]/g, 'q')}`;
  try {
    await signIn(page, admin.email);
    await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
    await page.goto('/settings/master-data');
    await page.getByRole('link', { name: 'Sprachen' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Sprachen' })).toBeVisible();
    await expect(page.locator('tr[data-language="de"]')).toContainText('Standard');
    await expect(page.locator('tr[data-language="en"]')).toContainText('Aktiv');
    await expect(page.locator('tr[data-language="en"]')).toContainText('100 %');

    await page.getByRole('button', { name: 'Sprache hinzufügen' }).click();
    const sheet = page.getByRole('dialog', { name: 'Sprache hinzufügen' });
    await sheet.getByLabel('Sprachcode *').fill(code);
    await sheet.getByLabel('Name *', { exact: true }).fill('Testsprache');
    await sheet.getByLabel('Name in der Sprache selbst *').fill('Testlingua');
    await sheet.getByLabel('Rechts nach links').check();
    await shot(page, 'sa23-add-language');
    await sheet.getByRole('button', { name: 'Hinzufügen' }).click();
    const row = page.locator(`tr[data-language="${code}"]`);
    await expect(row).toContainText('Inaktiv');
    await expect(row).toContainText('0 %');
    await expect(row).toContainText('Rechts nach links');
    // No texts yet: it cannot be switched on.
    await expect(row.getByRole('button', { name: /^Einschalten/ })).toHaveCount(0);
    await shot(page, 'sa23');

    await page.getByRole('button', { name: 'Rechts-nach-links-Vorschau' }).click();
    const preview = page.getByRole('dialog', { name: 'Rechts-nach-links-Vorschau' });
    await expect(preview.getByTestId('rtl-preview')).toHaveAttribute('dir', 'rtl');
    await shot(page, 'sa23-rtl-preview');
    await preview.getByRole('button', { name: 'Schließen' }).last().click();
    await expect(preview).toBeHidden();
  } finally {
    await ownerQuery('DELETE FROM locales WHERE code = $1', [code]);
  }
});

test('larger text on My profile, on the phone, stays on after signing in on another browser', async ({ page, browser }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { employee } = fixtures();
  await signIn(page, employee.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  try {
    await page.getByRole('button', { name: 'Konto-Menü' }).click();
    await page.getByRole('link', { name: /Mein Profil/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Mein Profil' })).toBeVisible();
    await expect(page.getByText(employee.email)).toBeVisible();
    // One hotel: no start hotel to choose.
    await expect(page.getByLabel('Standardhotel beim Start')).toHaveCount(0);
    await page.getByRole('switch', { name: 'Größere Schrift' }).click();
    await expect(page.getByText('Gespeichert.')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-text', 'large');
    await shot(page, 'com20-larger-text');

    const other = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const second = await other.newPage();
    await signIn(second, employee.email, PASSWORD);
    await expect(second.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
    await expect(second.locator('html')).toHaveAttribute('data-text', 'large');
    await other.close();
  } finally {
    // The other flows use this account at the normal size.
    await page.request.patch('/api/v1/account/preferences', {
      data: { largeText: false },
      headers: { origin: new URL(page.url()).origin },
    });
  }
});
