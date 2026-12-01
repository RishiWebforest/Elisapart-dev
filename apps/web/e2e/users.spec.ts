// Slice 1b-2 in a real browser: a Super Admin creates an account, gives a person a time-limited
// right on SA-05 and that person sees the new menu entry; a custom role is created on SA-06.
import { expect, test } from '@playwright/test';
import { fixtures, openMore, shot, signIn, typedDay } from './helpers';

const inDays = (days: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date(Date.now() + days * 86_400_000));

test('a new account is created with its first role and can be deactivated', async ({ page }) => {
  const { admin } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();

  await page.goto('/settings/users');
  await expect(page.getByRole('heading', { name: 'Benutzer & Konten' })).toBeVisible();
  await shot(page, 'sa04');
  await page.getByRole('button', { name: 'Benutzer anlegen' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: 'Konto anlegen' }).click();
  await expect(sheet.getByText('Pflichtfeld').first()).toBeVisible();
  await sheet.getByLabel('Vorname *').fill('Ayşe');
  await sheet.getByLabel('Nachname *').fill('Demir');
  await sheet.getByLabel('E-Mail *').fill('ayse.demir@example.test');
  await sheet.getByLabel('Erste Rolle *').selectOption({ label: 'Abteilungsleitung (DH)' });
  await sheet.getByRole('checkbox', { name: 'Test POT' }).check();
  await shot(page, 'sa04-create-user');
  await sheet.getByRole('button', { name: 'Konto anlegen' }).click();

  // The new account opens in the rights editor: invited, with its profile in the hotel.
  await expect(page.getByRole('heading', { name: 'Rechte', exact: true })).toBeVisible();
  await expect(page.getByText('Eingeladen')).toBeVisible();
  await expect(page.getByText('Abteilungsleitung (DH) · POT')).toBeVisible();

  await page.getByRole('button', { name: 'Deaktivieren' }).click();
  const confirm = page.getByRole('dialog');
  await confirm.getByLabel('Grund *').fill('Doch nicht eingestellt');
  await confirm.getByRole('button', { name: 'Deaktivieren' }).click();
  await expect(page.getByText('Deaktiviert', { exact: true })).toBeVisible();

  await page.goto('/settings/users?filter=DEACTIVATED');
  await expect(page.locator('a:visible', { hasText: 'Ayşe Demir' })).toBeVisible();
});

test('a time-limited right is granted and the person sees the new menu entry', async ({ page, browser }) => {
  const { admin, employee } = fixtures();
  // Before: an employee has no administration screens.
  const before = await browser.newContext({ locale: 'de-DE' });
  const employeeBefore = await before.newPage();
  await signIn(employeeBefore, employee.email);
  await expect(employeeBefore.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await expect(employeeBefore.getByRole('link', { name: 'Hotels & Zentrale' })).toHaveCount(0);
  // Beyond Home and Tasks the Archive (slice 2f) and My documents (step 3): "More" holds no administration entry.
  await expect((await openMore(employeeBefore)).getByRole('link')).toHaveText(['Archiv', 'Meine Dokumente']);
  await before.close();

  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto(`/settings/users/${employee.id}/rights`);
  await expect(page.getByRole('heading', { name: 'Rechte', exact: true })).toBeVisible();
  await expect(page.getByText('ohne zusätzliche Rechte')).toBeVisible();
  await shot(page, 'sa05');

  await page.getByRole('button', { name: 'Recht hinzufügen' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Modul *').selectOption({ label: 'Administration' });
  await sheet.getByLabel('Recht *').selectOption({ label: 'Einstellungen ansehen' });
  await sheet.getByLabel('Hotel *').selectOption({ label: 'Test POT' });
  await sheet.getByLabel('Gültig bis').fill(typedDay(inDays(7)));
  await sheet.getByLabel('Grund').fill('Vertretung der Hotelleitung');
  await shot(page, 'sa05-add-right');
  await sheet.getByRole('button', { name: 'Hinzufügen' }).click();

  await expect(page.getByText('Befristetes Recht', { exact: true })).toBeVisible();
  await expect(page.getByText(/1 zusätzliches Recht, davon 1 befristet/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Einstellungen ansehen' }).first()).toBeVisible();
  await shot(page, 'sa05-time-limited');

  // The person signs in and finds the new entry.
  const after = await browser.newContext({ locale: 'de-DE' });
  const employeeAfter = await after.newPage();
  await signIn(employeeAfter, employee.email);
  await expect(employeeAfter.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  // On the phone the administration entries are in the "More" sheet, which now exists for this person.
  await expect((await openMore(employeeAfter)).getByRole('link', { name: 'Hotels & Zentrale' })).toBeVisible();
  await after.close();

  // Revoking takes it away again.
  await page.getByRole('button', { name: 'Einstellungen ansehen' }).first().click();
  const detail = page.getByRole('dialog');
  await expect(detail.getByText('Vertretung der Hotelleitung')).toBeVisible();
  await detail.getByRole('button', { name: 'Recht entziehen' }).click();
  await expect(page.getByText('ohne zusätzliche Rechte')).toBeVisible();
});

// Review 05 fixes, part 5: the text shown instead of a hidden salary is changed on the rights page, for the
// hotel of the person, and taken away again so the central text shows.
test('the text instead of a hidden salary is changed for a hotel and taken back', async ({ page }) => {
  const { admin, employee } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto(`/settings/users/${employee.id}/rights`);
  await page.getByRole('button', { name: 'Feldrecht bearbeiten' }).click();
  const sheet = page.getByRole('dialog');
  const german = sheet.getByLabel('Ersatztext (Deutsch)', { exact: false });
  await expect(german).not.toHaveValue('');
  const central = await german.inputValue();
  await sheet.getByLabel('Text für').selectOption({ index: 1 });
  await expect(german).toHaveValue('');
  await expect(sheet.getByText(`Leer lassen, dann gilt der zentrale Text „${central}“.`)).toBeVisible();
  await german.fill('Nur im Lohnbüro');
  await sheet.getByRole('button', { name: 'Text speichern' }).click();
  await expect(sheet.getByText('Text gespeichert. Er gilt für alle, die das Feld nicht sehen dürfen.')).toBeVisible();
  await expect(german).toHaveValue('Nur im Lohnbüro');
  await german.fill('');
  await sheet.getByRole('button', { name: 'Text speichern' }).click();
  await expect(sheet.getByText('Text gespeichert. Er gilt für alle, die das Feld nicht sehen dürfen.')).toBeVisible();
  await sheet.getByLabel('Text für').selectOption({ index: 0 });
  await expect(german).toHaveValue(central);
});

test('profile rights are shown and a custom role is created', async ({ page }) => {
  const { admin } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/settings/roles');
  await expect(page.getByRole('heading', { name: 'Rollen & Profile' })).toBeVisible();
  await expect(page.getByText('9 Standardprofile · 1 eigene Rolle')).toBeVisible();
  await shot(page, 'sa06');

  await page.getByRole('button', { name: /LA · Hotelleitung/ }).click();
  const profile = page.getByRole('dialog');
  await expect(profile.getByText('Standardprofil · nicht änderbar')).toBeVisible();
  await expect(profile.getByText('lesen, bearbeiten, freigeben').first()).toBeVisible();
  await shot(page, 'sa06-profile');
  await profile.getByRole('button', { name: 'Schließen' }).last().click();

  await page.getByRole('button', { name: 'Eigene Rolle anlegen' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Name *').fill('Prüfung Reparaturen');
  await sheet.getByLabel('Basis *').selectOption({ label: 'Interne Assistenz (AST)' });
  await sheet.getByText('Technik', { exact: false }).first().click();
  await sheet.getByRole('checkbox', { name: 'Reparaturtickets lesen' }).check();
  await sheet.getByRole('checkbox', { name: 'Reparaturen prüfen und zurückgeben' }).check();
  await shot(page, 'sa06-custom');
  await sheet.getByRole('button', { name: 'Rolle anlegen' }).click();
  await expect(page.getByText('9 Standardprofile · 2 eigene Rollen')).toBeVisible();
  await expect(page.getByRole('button', { name: /Prüfung Reparaturen/ })).toBeVisible();
});
