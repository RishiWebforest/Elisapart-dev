// First slice of employees in a real browser (ADM-19, ADM-20): a Super Admin adds departments, creates
// an employee, changes the department from today, sets and cancels an exit date and links an account.
// An employee without the right gets "not found" for someone else's record.
import { expect, test } from '@playwright/test';
import { samplePdf } from '../../../packages/core/src/testing/sample-pdf';
import { fixtures, pick, shot, signIn } from './helpers';

const inDays = (days: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date(Date.now() + days * 86_400_000));
const german = (day: string) => day.split('-').reverse().join('.');

test('departments, a new employee, a change from today, exit date and linked account', async ({ page, browser }) => {
  const { admin, employee, hotel } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  // Work in one hotel: the departments of a hotel are switched per hotel.
  const switcher = page.getByLabel('Hotel wechseln');
  if (await switcher.count()) {
    const switched = page.waitForResponse((r) => r.url().includes('/session/active-unit') && r.ok());
    await switcher.selectOption(hotel);
    await switched;
  }

  await page.getByRole('link', { name: 'Mitarbeiter' }).first().click();
  await expect(page.getByRole('heading', { name: 'Mitarbeiter', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Abteilungen' }).click();
  for (const [code, name] of [
    ['FO', 'Front Office'],
    ['HK', 'Housekeeping'],
  ] as const) {
    await page.getByRole('button', { name: 'Abteilung anlegen' }).click();
    const sheet = page.getByRole('dialog');
    await sheet.getByLabel('Kürzel *').fill(code);
    await sheet.getByLabel('Name *').fill(name);
    await sheet.getByRole('button', { name: 'Speichern' }).click();
    await expect(page.getByRole('switch', { name: `${name} in diesem Hotel` })).toBeChecked();
  }
  await shot(page, 'adm19-departments');

  await page.getByRole('link', { name: 'Mitarbeiter', exact: true }).last().click();
  await page.getByRole('button', { name: 'Neuer Mitarbeiter' }).click();
  const create = page.getByRole('dialog');
  // U-8: the form starts fresh each time it is opened.
  await create.getByLabel('Vorname *').fill('Verworfen');
  await create.getByRole('button', { name: 'Abbrechen' }).click();
  await page.getByRole('button', { name: 'Neuer Mitarbeiter' }).click();
  await expect(create.getByLabel('Vorname *')).toHaveValue('');
  await create.getByRole('button', { name: 'Mitarbeiter anlegen' }).click();
  await expect(create.getByText('Pflichtfeld').first()).toBeVisible();
  await create.getByLabel('Vorname *').fill('Fatima');
  await create.getByLabel('Nachname *').fill('Haidari');
  await create.getByLabel('E-Mail *').fill('fatima.haidari@example.test');
  await create.getByLabel('Telefon *').fill('+49 331 555 1005');
  await create.getByLabel('Eintritt *').fill('01.01.2025');
  await create.getByLabel('Abteilung *').selectOption({ label: 'Front Office' });
  await pick(page, create.getByLabel('Funktion *'), 'Rezeption');
  await shot(page, 'adm19-new');
  await create.getByRole('button', { name: 'Mitarbeiter anlegen' }).click();

  await expect(page.getByRole('heading', { name: 'Fatima Haidari' })).toBeVisible();
  await expect(page.getByText('Front Office · Rezeption')).toBeVisible();
  // The record's history (COM-16, slice 2d).
  await page.getByRole('button', { name: 'Verlauf' }).click();
  await expect(page.getByRole('dialog', { name: 'Verlauf' }).getByText('Angelegt').first()).toBeVisible();
  await page.getByRole('dialog', { name: 'Verlauf' }).getByRole('button', { name: 'Schließen' }).last().click();
  const recordUrl = page.url();

  // The department changes from today: the old value stays in the history.
  await page.getByRole('button', { name: 'Ändern', exact: true }).click();
  const change = page.getByRole('dialog');
  await change.getByLabel('Abteilung *').selectOption({ label: 'Housekeeping' });
  await pick(page, change.getByLabel('Funktion *'), 'Zimmerreinigung');
  await change.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Housekeeping · Zimmerreinigung')).toBeVisible();
  await page.getByRole('button', { name: 'Verlauf' }).click();
  await expect(page.getByRole('dialog', { name: 'Verlauf' }).getByText(/Abteilung: Front Office → Housekeeping/)).toBeVisible();
  await page.getByRole('dialog', { name: 'Verlauf' }).getByRole('button', { name: 'Schließen' }).last().click();

  // Exit date: set, shown, taken back.
  const exit = inDays(30);
  await page.getByRole('button', { name: 'Austrittsdatum setzen' }).click();
  const exitSheet = page.getByRole('dialog');
  await exitSheet.getByLabel('Austrittsdatum *').fill(german(exit));
  await exitSheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Austritt geplant zum ${german(exit)}` })).toBeVisible();
  await expect(page.getByText('Austritt geplant', { exact: true })).toBeVisible();
  await shot(page, 'adm20-exit');
  await page.getByRole('button', { name: 'Austritt zurücknehmen' }).click();
  // Step 3, part 3 (ON-1, OF-5): a new employee is in onboarding, and returns there.
  await expect(page.getByText('Onboarding', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Verlauf' }).click();
  await expect(page.getByRole('dialog', { name: 'Verlauf' }).getByText('Status: Austritt geplant → Onboarding')).toBeVisible();
  await page.getByRole('dialog', { name: 'Verlauf' }).getByRole('button', { name: 'Schließen' }).last().click();

  // The account of the person: linked, with a way to its rights.
  await page.getByRole('button', { name: 'Konto verknüpfen' }).click();
  const link = page.getByRole('dialog');
  await pick(page, link.getByLabel('Konto *'), 'Lea Brandt');
  await link.getByRole('button', { name: 'Konto verknüpfen' }).click();
  await expect(page.getByRole('link', { name: 'Rechte öffnen' })).toBeVisible();
  await page.getByRole('button', { name: 'Verlauf' }).click();
  await expect(page.getByRole('dialog', { name: 'Verlauf' }).getByText('Verknüpft', { exact: true })).toBeVisible();
  await page.getByRole('dialog', { name: 'Verlauf' }).getByRole('button', { name: 'Schließen' }).last().click();
  await shot(page, 'adm20');

  // Step 3, part 1: working conditions from the entry date, a salary and bank details (the Super Admin
  // holds every right of the record).
  await page.getByRole('button', { name: 'Änderung mit Gültigkeitsdatum' }).click();
  const termsSheet = page.getByRole('dialog');
  await expect(termsSheet.getByLabel('Gültig ab *')).toHaveValue('01.01.2025');
  await pick(page, termsSheet.getByLabel('Arbeitszeitmodell *'), 'Vollzeit 40 h · 5 Tage');
  await termsSheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('40 Std./Woche · 5 Tage/Woche · 30 Urlaubstage')).toBeVisible();
  await page.getByRole('button', { name: 'Gehalt ändern' }).click();
  const salarySheet = page.getByRole('dialog');
  await salarySheet.getByLabel('Monatsgehalt brutto (€) *').fill('2.450,00');
  await salarySheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText(/2\.450,00\s€ seit 01\.01\.2025/)).toBeVisible();
  await page.getByRole('button', { name: 'Bankverbindung ändern' }).click();
  const bankSheet = page.getByRole('dialog');
  await bankSheet.getByLabel('IBAN *').fill('DE00 1234 5678 9012 3456 78');
  await bankSheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(bankSheet.getByText('Diese IBAN ist nicht gültig.')).toBeVisible();
  await bankSheet.getByLabel('IBAN *').fill('DE89 3704 0044 0532 0130 00');
  await bankSheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('IBAN endet auf 3000')).toBeVisible();
  await page.getByRole('button', { name: 'Bankverbindung anzeigen' }).click();
  await expect(page.getByText('DE89370400440532013000')).toBeVisible();
  await shot(page, 'adm20-conditions');

  // Step 3, part 2: the personnel file (ADM-21). Type and visibility first (no default), then the file.
  await page.getByRole('link', { name: 'Personalakte' }).click();
  await page.getByRole('button', { name: 'Dokument hochladen' }).click();
  const docSheet = page.getByRole('dialog');
  await docSheet.getByLabel('Art *').selectOption({ label: 'Arbeitsvertrag' });
  await docSheet.getByRole('button', { name: 'Weiter' }).click();
  await expect(docSheet.getByText('Bitte wählen, wer das Dokument sieht.')).toBeVisible();
  await docSheet.getByRole('radio', { name: /^Intern/ }).check();
  await docSheet.getByRole('button', { name: 'Weiter' }).click();
  const upload = page.locator('[data-upload-dialog]');
  await upload
    .locator('[data-file-input]')
    .setInputFiles([{ name: 'Arbeitsvertrag Haidari.pdf', mimeType: 'application/pdf', buffer: samplePdf(1, `Vertrag ${Date.now()}`) }]);
  await page.getByRole('button', { name: 'Hochladen (1 Datei)' }).click();
  await expect(upload.locator('[data-upload-item="done"]')).toBeVisible();
  await page.getByRole('button', { name: 'Schließen', exact: true }).last().click();
  const document = page.locator('[data-personnel-document]').filter({ hasText: /Arbeitsvertrag Haidari/ });
  await expect(document).toBeVisible();
  await expect(document.getByText('Intern', { exact: true })).toBeVisible();
  await shot(page, 'adm21');
  // Step 3, part 3: the onboarding checklist (ADM-22) shows what is still missing, finishing waits for it.
  await page.getByRole('link', { name: 'Onboarding' }).click();
  await expect(page.locator('[data-onboarding-item="account"]').getByText('Erledigt')).toBeVisible();
  await expect(page.locator('[data-onboarding-item="working-time"]').getByText('Erledigt')).toBeVisible();
  await expect(page.locator('[data-onboarding-item="role"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Onboarding abschließen' })).toBeDisabled();
  await shot(page, 'adm22');
  // Offboarding (ADM-23): no exit planned; the checks of later steps say so.
  await page.getByRole('link', { name: 'Offboarding' }).click();
  await expect(page.getByText('Kein Austritt geplant', { exact: false })).toBeVisible();
  await expect(page.locator('[data-offboarding-check="day-account"]').getByText('Kommt mit Ausbaustufe 6')).toBeVisible();
  await shot(page, 'adm23');
  // Representation (ADM-24): what a substitute never gets.
  await page.getByRole('link', { name: 'Vertretung' }).click();
  await expect(page.getByText('Rechteverwaltung')).toBeVisible();
  await shot(page, 'adm24');
  await page.getByRole('link', { name: 'Stammdaten' }).click();

  await page.goto('/admin/employees?q=Haidari');
  await expect(page.locator('a:visible', { hasText: 'Fatima Haidari' })).toBeVisible();
  await expect(page.locator('a:visible', { hasText: 'Housekeeping · Zimmerreinigung' })).toBeVisible();
  await shot(page, 'adm19');

  // Someone with only the employee profile: no menu entry, and the record of a colleague does not exist for them.
  const other = await browser.newContext({ locale: 'de-DE' });
  const employeePage = await other.newPage();
  await signIn(employeePage, employee.email);
  await expect(employeePage.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await expect(employeePage.getByRole('link', { name: 'Mitarbeiter' })).toHaveCount(0);
  const response = await employeePage.goto(recordUrl);
  expect(response?.status()).toBe(404);
  await other.close();
});
