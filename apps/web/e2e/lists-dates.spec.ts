// Slice 2a part 2 in a real browser: a list sorts by its column headings (U-9, LS-1), a log goes on
// with "more" (U-10, LS-3), and dates are DD.MM.YYYY and times 24-hour also in an English browser
// (U-11, DT-1). Fixtures of its own are made in the tests.
import { expect, test } from '@playwright/test';
import { config } from 'dotenv';
import { resolve } from 'node:path';
import pg from 'pg';
import { v7 } from 'uuid';
import { dayFromToday, fixtures, PASSWORD, pick, shot, signIn, typedDay } from './helpers';

config({ path: resolve(import.meta.dirname, '../../../.env.test'), quiet: true });

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_OWNER_URL });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.scope', 'system', true)`);
    const result = await client.query(sql, params);
    await client.query('COMMIT');
    return result.rows as T[];
  } finally {
    await client.end();
  }
}

test('the account list sorts by its headings on desktop and by a dropdown on the phone', async ({ page }) => {
  const { admin } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1024 });
  await page.goto('/settings/users');
  const firstName = () => page.locator('tbody tr').first().locator('td').first().locator('a').innerText();
  const name = page.getByRole('columnheader', { name: 'Name' });
  await expect(name).toHaveAttribute('aria-sort', 'ascending');
  const first = await firstName();
  // Pressed once the order turns round; the address carries it, so it can be linked and reloaded.
  await name.getByRole('link').click();
  await expect(page).toHaveURL(/sort=-name/);
  await expect(name).toHaveAttribute('aria-sort', 'descending');
  expect(await firstName()).not.toBe(first);
  await shot(page, 'u9-sorted');
  await page.reload();
  await expect(name).toHaveAttribute('aria-sort', 'descending');
  // Another column: people who never signed in come last.
  await page.getByRole('columnheader', { name: 'Letzte Anmeldung' }).getByRole('link').click();
  await expect(page).toHaveURL(/sort=lastSignIn/);
  await expect(page.getByRole('columnheader', { name: 'Letzte Anmeldung' })).toHaveAttribute('aria-sort', 'ascending');
  await expect(name).not.toHaveAttribute('aria-sort');
  // An order the list does not have in the address: the list comes in its own order.
  await page.goto('/settings/users?sort=password');
  await expect(name).toHaveAttribute('aria-sort', 'ascending');
  expect(await firstName()).toBe(first);

  // The phone shows cards, which have no headings: the same choice as a dropdown.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel('Sortieren nach').selectOption('-name');
  await expect(page).toHaveURL(/sort=-name/);
  await expect(page.getByLabel('Sortieren nach')).toHaveValue('-name');
});

test('the log of views shows its newest 20 entries and goes on with "more"', async ({ page }) => {
  const { admin, employee } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const tag = `Mehr-${Date.now().toString(36)}`;
  // 23 ended views of this admin, newest last; a view belongs to the admin's own session.
  const [session] = await rows<{ id: string }>(`SELECT id FROM sessions WHERE user_id = $1 ORDER BY started_at DESC LIMIT 1`, [admin.id]);
  // The log is read newest id first, and ids carry their time: made one after the other.
  for (let n = 1; n <= 23; n += 1)
    await rows(
      `INSERT INTO view_as_sessions (id, admin_user_id, target_user_id, session_id, reason, ended_at, end_reason)
       VALUES ($1, $2, $3, $4, $5, now(), 'ENDED_BY_ADMIN')`,
      [v7(), admin.id, employee.id, session?.id, `${tag} ${n}`],
    );
  try {
    await page.goto('/settings/view-as');
    const entries = page.getByRole('listitem').filter({ hasText: tag });
    await expect(entries).toHaveCount(20);
    await shot(page, 'u10-more');
    await page.getByRole('button', { name: 'Mehr laden' }).click();
    await expect(entries).toHaveCount(23);
  } finally {
    await rows(`DELETE FROM view_as_sessions WHERE reason LIKE $1`, [`${tag} %`]);
  }
});

test.describe('in an English browser', () => {
  test.use({ locale: 'en-US' });

  test('dates are typed and picked as DD.MM.YYYY and times in 24 hours; a time the clocks skip is refused', async ({ page }) => {
    const { admin, employee, hotel } = fixtures();
    // The sign-in screen follows the browser (English); the portal follows the account (German).
    await page.goto('/login');
    await page.locator('#email').fill(admin.email);
    await page.locator('#password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
    await page.goto('/tasks/new');
    const due = page.getByLabel('Fällig am *');
    const time = page.getByLabel('Uhrzeit (optional)');
    // Today, as the hotel writes it; the browser's own date field would show 11/26/2026 here.
    await expect(due).toHaveValue(typedDay(dayFromToday(0)));
    await expect(due).toHaveAttribute('placeholder', 'TT.MM.JJJJ');

    // A day that is not in the calendar: said as soon as the field is left, and not saved.
    await due.fill('31.02.2027');
    await due.blur();
    await expect(page.getByText('Kein gültiges Datum. Bitte als TT.MM.JJJJ eingeben.')).toBeVisible();
    // Short forms are completed on leaving the field.
    await due.fill('5.3.27');
    await due.blur();
    await expect(due).toHaveValue('05.03.2027');
    await time.fill('930');
    await time.blur();
    await expect(time).toHaveValue('09:30');
    await time.fill('2:30 PM');
    await time.blur();
    await expect(page.getByText('Keine gültige Uhrzeit. Bitte als HH:MM eingeben (24 Stunden).')).toBeVisible();

    // Picked from the calendar: next month, the 15th.
    await page.getByRole('button', { name: 'Kalender öffnen' }).click();
    const calendar = page.getByRole('dialog', { name: 'Kalender öffnen' });
    await expect(calendar.getByRole('button', { name: '05.03.2027' })).toHaveAttribute('aria-pressed', 'true');
    await shot(page, 'u11-calendar');
    await calendar.getByRole('button', { name: 'Nächster Monat' }).click();
    await calendar.getByRole('button', { name: '15.04.2027' }).click();
    await expect(due).toHaveValue('15.04.2027');
    await expect(calendar).toBeHidden();
    // By keyboard: arrow keys move the day, Enter takes it.
    await page.getByRole('button', { name: 'Kalender öffnen' }).click();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(due).toHaveValue('23.04.2027');
    // A time from the list.
    await page.getByRole('button', { name: 'Uhrzeit wählen' }).click();
    await page.getByRole('button', { name: '14:30', exact: true }).click();
    await expect(time).toHaveValue('14:30');

    // 28 March 2027, 02:30: the clocks go from 02:00 to 03:00, so this moment does not exist (DT-1).
    const title = `Zeitumstellung ${Date.now().toString(36)}`;
    await page.getByLabel('Titel *').fill(title);
    const hotelSelect = page.getByLabel('Hotel *');
    if (await hotelSelect.count()) await hotelSelect.selectOption(hotel);
    await pick(page, page.getByLabel('Zuständig *'), employee.name);
    await due.fill('28.03.2027');
    await time.fill('02:30');
    await page.getByRole('button', { name: 'Aufgabe anlegen' }).click();
    await expect(page.getByText(/Diese Uhrzeit gibt es an diesem Tag nicht/)).toBeVisible();
    await time.fill('03:30');
    await page.getByRole('button', { name: 'Aufgabe anlegen' }).click();
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await expect(page.getByText('Fällig 28.03.2027, 03:30').first()).toBeVisible();
  });
});
