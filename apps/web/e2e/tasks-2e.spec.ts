// Slice 2e part 2 in a real browser (phone viewport): a checklist task from a locked template (COM-11,
// COM-12): the employee answers item by item, a failed item needs its photo and a comment, then hands it
// in. A recurring task with proof (RC-1, TK-2): "done" without a file is refused; the series shows what
// comes next; "Given by me" lists it.
import { expect, test, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { v7 } from 'uuid';
import { fixtures, pick, shot, signIn } from './helpers';

const origin = (page: Page) => ({ origin: new URL(page.url()).origin });
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(2048)]);

test('a checklist from a locked template: answered item by item, a failed item with photo and comment, handed in', async ({
  page,
  browser,
}) => {
  const { admin, employee, hotel } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const name = `Wäschebestand ${Date.now().toString(36).slice(-5)}`;
  const template = v7();
  const made = await page.request.put(`/api/v1/templates/${template}`, {
    data: {
      kind: 'CHECKLIST',
      name,
      use: 'LOCKED',
      content: {
        title: 'Wäschebestand prüfen',
        description: 'Jedes Regal zählen.',
        reviewRequired: true,
        proofRequired: false,
        compliance: false,
        items: [
          { label: 'Laken gezählt', kind: 'NUMBER', photoRequired: false, target: 40 },
          { label: 'Regal sauber', kind: 'PASS_FAIL', photoRequired: true, target: null },
          { label: 'Liste abgelegt', kind: 'CHECK', photoRequired: false, target: null },
        ],
      },
    },
    headers: origin(page),
  });
  expect(made.status()).toBe(201);

  await page.goto('/tasks/new');
  const hotelSelect = page.getByLabel('Hotel *');
  if (await hotelSelect.count()) await hotelSelect.selectOption(hotel);
  await page.getByLabel('Vorlage').selectOption({ label: `${name} (Checkliste)` });
  await expect(page.getByText(/Gesperrte Vorlage/)).toBeVisible();
  await expect(page.getByLabel('Titel *')).toHaveValue('Wäschebestand prüfen');
  await expect(page.getByLabel('Beschreibung')).toHaveAttribute('readonly', '');
  await pick(page, page.getByLabel('Zuständig *'), employee.name);
  await shot(page, 'com11-template');
  await page.getByRole('button', { name: 'Aufgabe anlegen' }).click();
  await expect(page.getByRole('heading', { name: 'Wäschebestand prüfen' })).toBeVisible();
  await expect(page.getByText(`Checkliste · ${name}`)).toBeVisible();
  await expect(page.getByText('0 von 3 erledigt')).toBeVisible();
  const taskUrl = page.url();

  const other = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mine = await other.newPage();
  await signIn(mine, employee.email);
  await expect(mine.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await mine.goto(`${taskUrl}/checklist`);
  const item = (label: string) => mine.locator('li').filter({ hasText: label }).first();
  await expect(item('Laken gezählt')).toContainText('Soll: 40');
  await item('Laken gezählt').getByLabel('Wert').fill('38');
  await item('Laken gezählt').getByRole('button', { name: 'Speichern' }).click();
  await expect(mine.getByText('1 von 3 erledigt')).toBeVisible();
  await expect(mine.getByText(/Teilweise erledigt/)).toBeVisible();
  // A failed item: the comment first, then the photo.
  await item('Regal sauber').getByRole('button', { name: 'Mangel' }).click();
  await item('Regal sauber').getByLabel('Kommentar *').fill('Staub auf dem obersten Brett');
  await item('Regal sauber').getByRole('button', { name: 'Als Mangel speichern' }).click();
  await expect(item('Regal sauber')).toContainText('Für diesen Punkt ist zuerst ein Foto nötig.');
  await item('Regal sauber').getByRole('button', { name: 'Dateien hinzufügen' }).click();
  const dialog = mine.locator('[data-upload-dialog]');
  await dialog.locator('[data-file-input]').setInputFiles([{ name: 'regal.jpg', mimeType: 'image/jpeg', buffer: jpeg() }]);
  await mine.getByRole('button', { name: 'Hochladen (1 Datei)' }).click();
  await expect(dialog.locator('[data-upload-item="done"]')).toContainText('regal.jpg');
  await mine.getByRole('button', { name: 'Schließen', exact: true }).last().click();
  await item('Regal sauber').getByRole('button', { name: 'Als Mangel speichern' }).click();
  await expect(item('Regal sauber')).toContainText(`Mangel gemeldet von ${employee.name}`);
  await item('Liste abgelegt').getByRole('button', { name: 'Erledigt' }).click();
  await expect(mine.getByText('3 von 3 erledigt')).toBeVisible();
  await shot(mine, 'com12');
  await mine.getByRole('button', { name: 'Zur Prüfung geben' }).click();
  await expect(mine).toHaveURL(taskUrl);
  await expect(mine.getByText('3 von 3 erledigt')).toBeVisible();
  // With the reviewer the checklist is locked.
  await mine.goto(`${taskUrl}/checklist`);
  await expect(mine.getByText(/liegt zur Prüfung vor/)).toBeVisible();
  await expect(item('Liste abgelegt').getByRole('button', { name: 'Zurücksetzen' })).toHaveCount(0);
  await other.close();
});

test('a recurring task with proof: the first occurrence at once, "done" refused without a file, the series', async ({ page }) => {
  const { admin, employee, hotel } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const title = `Kühlraum Temperatur ${Date.now().toString(36).slice(-5)}`;
  await page.goto('/tasks/new');
  const hotelSelect = page.getByLabel('Hotel *');
  if (await hotelSelect.count()) await hotelSelect.selectOption(hotel);
  await page.getByLabel('Titel *').fill(title);
  await pick(page, page.getByLabel('Zuständig *'), employee.name);
  await page.getByRole('switch', { name: 'Nachweis erforderlich' }).click();
  await page.getByRole('switch', { name: 'Wiederholen' }).click();
  await expect(page.getByLabel('Erste Fälligkeit *')).toBeVisible();
  // Weekly on today's weekday (the start): today and in a week are within the lead days.
  await expect(page.getByLabel('Einheit')).toHaveValue('WEEK');
  await shot(page, 'com11-recurring');
  await page.getByRole('button', { name: 'Wiederkehrende Aufgabe anlegen' }).click();

  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await expect(page.getByText('Nachweis fehlt')).toBeVisible();
  await expect(page.getByText(/^Termin vom /)).toBeVisible();
  await page.getByRole('button', { name: 'Erledigt' }).click();
  await expect(page.getByText('Diese Aufgabe braucht einen Nachweis: fügen Sie zuerst eine Datei hinzu.')).toBeVisible();
  await page.getByRole('button', { name: 'Serie' }).click();
  const sheet = page.getByRole('dialog', { name: 'Serie' });
  await expect(sheet).toContainText('Jede Woche am');
  await expect(sheet).toContainText('Bisher angelegt');
  await expect(sheet).toContainText('2');
  await shot(page, 'com10-series');
  await sheet.getByRole('button', { name: 'Schließen' }).last().click();

  await page.goto('/tasks?scope=given&tab=upcoming');
  await expect(page.getByRole('heading', { name: 'Von mir vergebene Aufgaben' })).toBeVisible();
  await expect(page.getByRole('link').filter({ hasText: title }).first()).toContainText('Wiederkehrend');
});
