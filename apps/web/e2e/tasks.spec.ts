// First slice of tasks in a real browser (COM-09, COM-10, COM-11): an admin gives an employee a task
// with a review; the employee finds it under "upcoming", starts it and hands it in; the admin sends it
// back with a comment, the employee hands it in again, the admin approves.
import { expect, test, type Page } from '@playwright/test';
import { dayFromToday, fixtures, pick, shot, signIn } from './helpers';

async function openTask(page: Page, title: string, tab?: string) {
  await page.goto(tab ? `/tasks?tab=${tab}` : '/tasks');
  await page.getByRole('link', { name: new RegExp(title) }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

test('a task with a review goes from the admin to the employee and back', async ({ page, browser }) => {
  const { admin, employee, hotel } = fixtures();
  const title = 'Schlüsselkasten Rezeption prüfen';
  const dueOn = dayFromToday(3);
  const dueLabel = dueOn.split('-').reverse().join('.');
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();

  await page.getByRole('link', { name: 'Aufgaben' }).first().click();
  await expect(page.getByRole('heading', { name: 'Meine Aufgaben' })).toBeVisible();
  await page.getByRole('link', { name: 'Neue Aufgabe' }).click();
  await expect(page.getByRole('heading', { name: 'Neue Aufgabe' })).toBeVisible();
  await page.getByRole('button', { name: 'Aufgabe anlegen' }).click();
  await expect(page.getByText('Pflichtfeld').first()).toBeVisible();
  await page.getByLabel('Titel *').fill(title);
  await page.getByLabel('Beschreibung').fill('Alle Schlüssel gegen die Liste prüfen, fehlende sofort melden.');
  const hotelSelect = page.getByLabel('Hotel *');
  if (await hotelSelect.count()) await hotelSelect.selectOption(hotel);
  // The picker offers the hotel's people who can work tasks; the search narrows them down.
  await page.getByLabel('Zuständig *').click();
  const people = page
    .locator('dialog[open]')
    .filter({ has: page.locator('[data-picker]') })
    .last();
  await expect(people.locator('[data-pick]').filter({ hasText: 'Lea Brandt' })).toHaveCount(1);
  await shot(page, 'com30');
  await people.getByRole('searchbox').fill('gibt es nicht');
  await expect(people.getByText('Nichts gefunden.')).toBeVisible();
  await people.getByRole('button', { name: 'Abbrechen' }).click();
  await pick(page, page.getByLabel('Zuständig *'), employee.name);
  await expect(page.getByLabel('Zuständig *')).toContainText(employee.name);
  // A time is optional; with one the task is due at that moment instead of at the end of the day.
  // Due in three days, so the flow reads the same at any time of day (also across midnight).
  await page.getByLabel('Fällig am *').fill(dueLabel);
  await page.getByLabel('Uhrzeit (optional)').fill('09:30');
  await page.getByRole('switch', { name: /Prüfung erforderlich/ }).click();
  await shot(page, 'com11');
  await page.getByRole('button', { name: 'Aufgabe anlegen' }).click();

  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await expect(page.getByText(/^POT-TSK-\d{4}-\d{5} · /)).toBeVisible();
  // The task's history (COM-16, slice 2d).
  await page.getByRole('button', { name: 'Verlauf' }).click();
  await expect(page.getByRole('dialog', { name: 'Verlauf' }).getByText('Angelegt').first()).toBeVisible();
  await page.getByRole('dialog', { name: 'Verlauf' }).getByRole('button', { name: 'Schließen' }).last().click();
  await expect(page.getByText(`Fällig ${dueLabel}, 09:30`).first()).toBeVisible();
  const taskUrl = page.url();

  // The employee: the task is under "upcoming"; start, then hand in for review.
  const other = await browser.newContext({ locale: 'de-DE' });
  const mine = await other.newPage();
  await signIn(mine, employee.email);
  await expect(mine.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await mine.getByRole('link', { name: 'Aufgaben' }).first().click();
  await mine.getByRole('link', { name: /Demnächst/ }).click();
  await expect(mine.getByRole('link', { name: new RegExp(title) })).toBeVisible();
  await shot(mine, 'com09');
  await mine.getByRole('link', { name: new RegExp(title) }).click();
  await mine.getByRole('button', { name: 'Starten' }).click();
  await expect(mine.getByText('In Arbeit', { exact: true })).toBeVisible();
  await mine.getByRole('button', { name: 'Zur Prüfung geben' }).click();
  await expect(mine.getByText(/Wartet auf Prüfung durch/)).toBeVisible();
  await expect(mine.getByRole('button', { name: 'Prüfung bestätigen' })).toHaveCount(0);

  // The admin sends it back with a comment.
  await openTask(page, title, 'for-review');
  await expect(page.getByText('Wartet auf deine Prüfung')).toBeVisible();
  await page.getByRole('button', { name: 'Zurückgeben' }).click();
  const back = page.getByRole('dialog');
  await back.getByRole('button', { name: 'Zurückgeben' }).click();
  await expect(back.getByText('Pflichtfeld')).toBeVisible();
  await back.getByLabel('Was fehlt noch? *').fill('Die unterschriebene Liste fehlt.');
  await back.getByRole('button', { name: 'Zurückgeben' }).click();
  await expect(page.getByText('In Arbeit · zurückgegeben')).toBeVisible();

  // The employee sees the comment and hands it in again; the admin approves.
  await mine.reload();
  await expect(mine.getByRole('status').filter({ hasText: 'Die unterschriebene Liste fehlt.' })).toBeVisible();
  await mine.getByRole('button', { name: 'Zur Prüfung geben' }).click();
  await expect(mine.getByText(/Wartet auf Prüfung durch/)).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Prüfung bestätigen' }).click();
  await page.getByRole('button', { name: 'Verlauf' }).click();
  await expect(page.getByRole('dialog', { name: 'Verlauf' }).getByText('Genehmigt')).toBeVisible();
  await page.getByRole('dialog', { name: 'Verlauf' }).getByRole('button', { name: 'Schließen' }).last().click();
  await expect(page.getByText('Erledigt', { exact: true })).toBeVisible();
  await shot(page, 'com10');
  await page.goto('/tasks?tab=history&scope=all');
  await expect(page.getByRole('link', { name: new RegExp(title) })).toBeVisible();
  await other.close();

  // A visitor who is not signed in is sent to sign-in, with the way back to the task.
  const third = await browser.newContext({ locale: 'de-DE' });
  const stranger = await third.newPage();
  const response = await stranger.goto(taskUrl);
  expect(response?.url()).toContain('/login');
  await third.close();
});
