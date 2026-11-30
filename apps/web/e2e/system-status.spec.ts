// Slice 2h part 1 in a real browser: System status (SA-16). A failure made on purpose is kept, shown
// grouped with its reference and marked completed; a failed page shows the short reference and "Report a
// problem" carries it; a problem report from the phone is answered and the reporter reads the reply.
import { expect, test } from '@playwright/test';
import { fixtures, shot, signIn } from './helpers';

test('a failure is kept and grouped with its reference, and marked completed', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1024 });
  const { admin } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/settings/audit');
  await page.getByRole('link', { name: 'Systemstatus' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Systemstatus' })).toBeVisible();
  await page.getByRole('button', { name: 'Testfehler auslösen' }).click();
  const result = page.getByTestId('test-result');
  await expect(result).toContainText(/Referenz E-[A-Z0-9]{5}/);
  const reference = /E-[A-Z0-9]{5}/.exec((await result.textContent()) ?? '')?.[0] ?? '';

  const row = page.locator('[data-error-group]').filter({ hasText: 'Test error made on System status' }).first();
  await expect(row).toBeVisible();
  await shot(page, 'sa16');
  await row.getByRole('button', { name: /^Details/ }).click();
  const drawer = page.getByRole('dialog').filter({ hasText: 'Letzte Vorkommen' });
  await expect(drawer.getByTestId('group-reference')).toHaveText(reference);
  await expect(drawer).toContainText('/api/v1/system/test-error');
  await shot(page, 'sa16-error-detail');
  await drawer.getByRole('button', { name: 'Als erledigt markieren' }).click();
  await expect(page.locator('[data-error-group]').filter({ hasText: 'Test error made on System status' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Erledigt', exact: true }).first().click();
  await expect(page.locator('[data-error-group]').filter({ hasText: 'Test error made on System status' }).first()).toBeVisible();
});

test('a failed page shows its short reference, and "Report a problem" carries it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { admin } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/settings/system/test-error');
  await expect(page.getByText(/Referenz E-[A-Z0-9]{5}/).first()).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Problem melden' }).click();
  const dialog = page.getByRole('dialog', { name: 'Problem melden' });
  await expect(dialog).toContainText(/Fehlerreferenz\s*E-[A-Z0-9]{5}/);
  await dialog.getByLabel('Was ist passiert? *').fill('Die Testseite zeigt einen Fehler, wie erwartet.');
  await dialog.getByRole('button', { name: 'Meldung senden' }).click();
  await expect(page.getByRole('dialog', { name: 'Meldung gesendet' }).getByTestId('report-reference')).toHaveText(/^P-[A-Z0-9]{5}$/);
});

test('a problem report is answered on System status; the reporter reads the reply', async ({ browser }) => {
  const { admin, employee } = fixtures();
  const tag = Date.now().toString(36).slice(-5);
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const person = await phone.newPage();
  await signIn(person, employee.email);
  await expect(person.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await person.getByRole('button', { name: 'Konto-Menü' }).click();
  await person.getByRole('button', { name: 'Problem melden' }).click();
  const dialog = person.getByRole('dialog', { name: 'Problem melden' });
  await dialog.getByLabel('Was ist passiert? *').fill(`Meine Aufgaben laden langsam ${tag}.`);
  await dialog.getByRole('button', { name: 'Meldung senden' }).click();
  const sent = person.getByRole('dialog', { name: 'Meldung gesendet' });
  const reference = (await sent.getByTestId('report-reference').textContent()) ?? '';
  expect(reference).toMatch(/^P-/);
  await sent.getByRole('button', { name: 'Schließen' }).last().click();

  const desk = await browser.newContext({ viewport: { width: 1440, height: 1024 } });
  const page = await desk.newPage();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/settings/system');
  const row = page.locator(`[data-report="${reference}"]`);
  await expect(row).toContainText('Offen');
  await row.getByRole('button', { name: /^Öffnen/ }).click();
  const sheet = page.getByRole('dialog').filter({ hasText: `Meine Aufgaben laden langsam ${tag}.` });
  await sheet.getByLabel('Antwort').fill(`Danke, wir schauen es uns an (${tag}).`);
  await shot(page, 'sa16-report');
  await sheet.getByRole('button', { name: 'Antwort senden' }).click();
  await expect(sheet.getByTestId('replies')).toContainText(`Danke, wir schauen es uns an (${tag}).`);
  await expect(sheet).toContainText('In Arbeit');
  await desk.close();

  await expect(async () => {
    await person.goto('/inbox');
    await expect(person.getByText(`Antwort auf deine Meldung ${reference}`)).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  await expect(person.getByText(`Danke, wir schauen es uns an (${tag}).`).first()).toBeVisible();
  await phone.close();
});
