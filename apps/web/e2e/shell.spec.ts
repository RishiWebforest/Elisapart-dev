// COM-05 and COM-23 in a real browser (slice 2a, part 1): the menu holds what opens (rule N-1), on the
// phone as a bottom bar with "More", on desktop as a sidebar in sections; a section without the right
// says "no access", a module that is not live says so, an unknown address is "not found".
import { expect, test, type Page } from '@playwright/test';
import { config } from 'dotenv';
import { resolve } from 'node:path';
import pg from 'pg';
import { fixtures, openMore, shot, signIn } from './helpers';

config({ path: resolve(import.meta.dirname, '../../../.env.test'), quiet: true });

/** A statement as the database owner in system scope, for what no screen of this slice can do yet. */
async function asOwner(sql: string, params: unknown[] = []): Promise<void> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_OWNER_URL });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.scope', 'system', true)`);
    await client.query(sql, params);
    await client.query('COMMIT');
  } finally {
    await client.end();
  }
}

const welcome = (page: Page) => expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
const bar = (page: Page) => page.locator('nav[aria-label="Hauptnavigation"]:visible');

test('an employee on the phone: Home and Tasks in the bottom bar, "New" starts a task, and plain pages for what is not theirs', async ({
  page,
}) => {
  const { employee } = fixtures();
  await signIn(page, employee.email);
  await welcome(page);
  // The bottom bar: two entries; "More" holds only the Archive (slice 2f).
  await expect(bar(page).getByRole('link')).toHaveText(['Home', 'Aufgaben']);
  await expect((await openMore(page)).getByRole('link')).toHaveText(['Archiv', 'Meine Dokumente']);
  await page.keyboard.press('Escape');
  await shot(page, 'com05-employee');
  await page.getByRole('link', { name: /^Neu/ }).click();
  await expect(page.getByRole('heading', { name: 'Neue Aufgabe' })).toBeVisible();

  // EP-1: a section without the right names the section, never a record, and answers 403.
  const refused = await page.goto('/settings/users');
  expect(refused?.status()).toBe(403);
  await expect(page.getByRole('heading', { name: 'Kein Zugriff', exact: true })).toBeVisible();
  await expect(page.getByText('Für „Benutzer & Rechte“ fehlt dir die Berechtigung.')).toBeVisible();
  await shot(page, 'com23-403');
  // D-4: the list of employees is for people who may view more than their own record.
  expect((await page.goto('/admin/employees'))?.status()).toBe(403);
  await expect(page.getByText('Für „Mitarbeiter“ fehlt dir die Berechtigung.')).toBeVisible();
  // A record that does not exist (or is not theirs): the designed "not found" inside the menu, 404.
  const missing = await page.goto('/tasks/0190a0a0-0000-7000-8000-000000000000');
  expect(missing?.status()).toBe(404);
  await expect(page.getByText('Seite nicht gefunden (404)')).toBeVisible();
  await expect(bar(page)).toBeVisible();
  await shot(page, 'com23-404');
  // An address that belongs to no part of the portal: the same block, without the menu.
  expect((await page.goto('/gibt-es-nicht'))?.status()).toBe(404);
  await expect(page.getByText('Seite nicht gefunden (404)')).toBeVisible();
  await page.getByRole('link', { name: 'Zur Startseite' }).click();
  await welcome(page);
});

test('the Super Admin on desktop: the sidebar in sections, and every entry opens', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1024 });
  const { admin } = fixtures();
  await signIn(page, admin.email);
  await welcome(page);
  const menu = bar(page);
  for (const section of ['BEREICHE', 'ADMINISTRATION', 'SYSTEM']) await expect(menu.getByText(section, { exact: true })).toBeVisible();
  const names = await menu.getByRole('link').allInnerTexts();
  // Step 5: "Dienstplan" and "Dienstplan & Zeit" show once the roster is switched on in the hotel, which another
  // flow does (hotels.spec); step 6: its module row switches the time clock on too, which adds "Zeit & Abwesenheiten"
  // (time settings, ADM-18). Each entry that shows is still opened below.
  const optional = (name: string) => !['Dienstplan', 'Dienstplan & Zeit', 'Zeit & Abwesenheiten'].includes(name);
  expect(names.map((name) => name.split('\n')[0] as string).filter(optional)).toEqual([
    'Home',
    'Aufgaben',
    'Archiv',
    'Meine Dokumente',
    'Meine Freigaben',
    'Mitarbeiter',
    'Apartments & Bereiche',
    'Hotel-Einstellungen',
    'Hotels & Zentrale',
    'Benutzer & Rechte',
    'Stammdaten',
    'Regeln',
    'Schnittstellen',
    'Audit & Support',
  ]);
  await shot(page, 'com05-admin');
  for (const name of names.map((n) => n.split('\n')[0] as string)) {
    await menu
      .getByRole('link', { name, exact: name === 'Home' })
      .first()
      .click();
    await expect(menu.getByRole('link', { name }).first()).toHaveAttribute('aria-current', 'page');
    // No "not found", "no access" or error page behind any entry.
    await expect(page.locator('[data-error-page]')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  }
  // N-3, the display filter: "Personal" puts the administration sections away, is kept over a reload,
  // and takes no right: the page still opens by its address.
  try {
    await page.getByRole('button', { name: 'Konto-Menü' }).click();
    // The choice is saved in the background; wait for it before leaving the page.
    await Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/api/v1/account/preferences') && response.ok()),
      page.locator('#account-menu').getByRole('button', { name: 'Persönlich' }).click(),
    ]);
    // Home, Tasks, the Archive (2f), My documents (step 3) and My approvals (2e) are the person's own areas, and
    // the roster (step 5) when it is switched on.
    const own = 5 + (names.some((name) => name.startsWith('Dienstplan & Zeit')) ? 1 : 0);
    await expect(menu.getByRole('link')).toHaveCount(own);
    await shot(page, 'com05-filter-personal');
    expect((await page.goto('/settings/users'))?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1, name: 'Benutzer & Konten' })).toBeVisible();
    await expect(bar(page).getByRole('link')).toHaveCount(own);
    await page.getByRole('button', { name: 'Konto-Menü' }).click();
    await page.locator('#account-menu').getByRole('button', { name: 'Admin', exact: true }).click();
    await expect(bar(page).getByRole('link')).toHaveCount(names.length);
  } finally {
    await asOwner(`UPDATE user_preferences SET display_filter = 'ADMIN' WHERE user_id = $1`, [admin.id]);
  }
  // The same entries on the phone: two in the bar, the rest in "More".
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(bar(page).getByRole('link')).toHaveText(['Home', 'Aufgaben']);
  const more = await openMore(page);
  await expect(more.getByRole('link').first()).toBeVisible();
  const inMore = (await more.getByRole('link').allInnerTexts()).map((name) => name.split('\n')[0] as string).filter(optional);
  expect(inMore).toEqual([
    // With what waits for the Super Admin's decision, if anything.
    'Archiv',
    'Meine Dokumente',
    expect.stringMatching(/^Meine Freigaben/),
    'Mitarbeiter',
    'Apartments & Bereiche',
    'Hotel-Einstellungen',
    'Hotels & Zentrale',
    'Benutzer & Rechte',
    'Stammdaten',
    'Regeln',
    'Schnittstellen',
    'Audit & Support',
  ]);
  await shot(page, 'com05-more');
});

test('Tasks still in Test for the hotel: no entry and no "New" for an employee, and the page says the module is not enabled', async ({
  page,
}) => {
  const { employee, hotel } = fixtures();
  await asOwner(`INSERT INTO unit_modules (id, unit_id, module, stage) VALUES (gen_random_uuid(), $1, 'tasks', 'TEST')`, [hotel]);
  try {
    await signIn(page, employee.email);
    await welcome(page);
    await expect(page.getByRole('link', { name: 'Aufgaben' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: /^Neu/ })).toHaveCount(0);
    const response = await page.goto('/tasks');
    expect(response?.status()).toBe(403);
    await expect(page.getByRole('heading', { name: 'Aufgaben', exact: true })).toBeVisible();
    await expect(page.getByText('Modul nicht aktiviert', { exact: true })).toBeVisible();
    await expect(page.getByText(/Aufgaben ist für .+ nicht aktiviert/)).toBeVisible();
    await expect(page.getByText('noch nicht freigeschaltet')).toBeVisible();
    await shot(page, 'com23-module');
  } finally {
    await asOwner(`DELETE FROM unit_modules WHERE unit_id = $1 AND module = 'tasks' AND stage = 'TEST'`, [hotel]);
  }
});
