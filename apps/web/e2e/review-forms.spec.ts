// Review checks of the admin forms (findings E3, E4, E5, E7, E8, E10) and form flows: sign-in
// validation, duplicates, a double click on a create button, deactivating and reactivating a person,
// and the reason for switching a module off. Fixtures of its own are made in beforeAll.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { config } from 'dotenv';
import { resolve } from 'node:path';
import pg from 'pg';
import { fillMoment, ownerQuery, PASSWORD, signIn } from './helpers';

config({ path: resolve(import.meta.dirname, '../../../.env.test'), quiet: true });

interface Account {
  id: string;
  email: string;
}
let hotelA = '';
let hotelB = '';
let codeA = '';
let codeB = '';
let admin: Account;
let twoHotels: Account;
let statusPerson: Account;
let longReason: Account;
let conflictPerson: Account;
let sessionPerson: Account;
let overwritePerson: Account;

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

/** A hotel code nobody uses yet (the fixtures are made again when a failed test restarts the worker). */
async function freshCode(prefix: string): Promise<string> {
  const taken = new Set((await rows<{ code: string }>('SELECT code FROM units')).map((r) => r.code));
  const free = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => `${prefix}${c}`).find((code) => !taken.has(code));
  if (!free) throw new Error(`no free hotel code with ${prefix}`);
  return free;
}

test.beforeAll(async () => {
  const testing = await import('@elisapart/core/testing');
  const named = async (account: Account, firstName: string, lastName: string) => {
    await testing.system((tx) =>
      tx.user.update({ where: { id: account.id }, data: { firstName, lastName, displayName: `${firstName} ${lastName}` } }),
    );
    return account;
  };
  codeA = await freshCode('RF');
  hotelA = await testing.createUnit(codeA);
  codeB = await freshCode('RF');
  hotelB = await testing.createUnit(codeB);
  admin = await named(await testing.createUserWithPassword(PASSWORD), 'Rosa', 'Formular');
  await testing.assignRole(admin.id, 'SA');
  twoHotels = await named(await testing.createUserWithPassword(PASSWORD), 'Felix', 'Zweihotel');
  await testing.assignRole(twoHotels.id, 'EMP', hotelA);
  await testing.assignRole(twoHotels.id, 'EMP', hotelB);
  statusPerson = await named(await testing.createUserWithPassword(PASSWORD), 'Karl', 'Status');
  await testing.assignRole(statusPerson.id, 'EMP', hotelA);
  longReason = await named(await testing.createUserWithPassword(PASSWORD), 'Lena', 'Langgrund');
  await testing.assignRole(longReason.id, 'EMP', hotelA);
  conflictPerson = await named(await testing.createUserWithPassword(PASSWORD), 'Edda', 'Konflikt');
  await testing.assignRole(conflictPerson.id, 'EMP', hotelA);
  sessionPerson = await named(await testing.createUserWithPassword(PASSWORD), 'Sven', 'Sitzung');
  await testing.assignRole(sessionPerson.id, 'EMP', hotelA);
  overwritePerson = await named(await testing.createUserWithPassword(PASSWORD), 'Olga', 'Vorrang');
  await testing.assignRole(overwritePerson.id, 'EMP', hotelA);
});

test.afterAll(async () => {
  const core = await import('@elisapart/core');
  await core.disconnectDb();
});

/** Messages on the page; Next's route announcer also has role=alert and is left out. */
const alerts = (page: Page) => page.locator('[role="alert"]:not(#__next-route-announcer__)');
const welcome = (page: Page) => expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();

async function signedIn(browser: Browser, account: Account): Promise<Page> {
  const context = await browser.newContext({ locale: 'de-DE' });
  const page = await context.newPage();
  await signIn(page, account.email);
  await welcome(page);
  return page;
}

test('sign-in: empty fields cannot be sent; a malformed address is refused with a message; nobody is signed in', async ({ page }) => {
  await page.goto('/login');
  const button = page.getByRole('button', { name: 'Anmelden', exact: true });
  await expect(button).toBeDisabled();
  await page.locator('#email').fill('keine-adresse');
  await expect(button).toBeDisabled();
  await page.locator('#email').fill('');
  await page.locator('#password').fill(PASSWORD);
  await expect(button).toBeDisabled();
  // Enter in the empty address field sends nothing either.
  let sent = 0;
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/auth/password')) sent += 1;
  });
  await page.locator('#email').press('Enter');
  await expect(page).toHaveURL(/\/login$/);

  await page.locator('#email').fill('keine-adresse');
  await page.locator('#password').fill(PASSWORD);
  const answer = page.waitForResponse((r) => r.url().includes('/api/v1/auth/password'));
  await button.click();
  const response = await answer;
  const alert = alerts(page);
  await expect(alert).toBeVisible();
  console.log(
    `sign-in malformed observed: status ${response.status()}; shown "${(await alert.innerText()).replace(/\s+/g, ' ')}"; requests ${sent}`,
  );
  expect(sent).toBe(1);
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/login\?next=/);
});

test('E3: cancelling the identity check gives the submit button back', async ({ page }) => {
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto('/settings/support');
  await page.getByRole('button', { name: 'Support-Zugang gewähren' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Hotel *').selectOption({ label: `Test ${codeA}` });
  await sheet.getByRole('checkbox', { name: 'Dienstplan & Zeit lesen' }).check();
  const until = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', dateStyle: 'short', timeStyle: 'short' })
    .format(new Date(Date.now() + 2 * 3_600_000))
    .replace(' ', 'T');
  await fillMoment(sheet, 'Bis *', until);
  await sheet.getByLabel('Grund *').fill('Prüfung Abbrechen');
  // The identity check of the sign-in is long past.
  await ownerQuery(`UPDATE sessions SET step_up_at = now() - interval '1 day' WHERE user_id = $1 AND ended_at IS NULL`, [admin.id]);
  const submit = page.getByRole('button', { name: 'Zugang gewähren', exact: true });
  await submit.click();
  const check = page.locator('dialog[open]').filter({ hasText: 'Bitte bestätigen' });
  await expect(check).toBeVisible();
  await check.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(check).toHaveCount(0);
  console.log(`E3 observed: submit disabled after cancel = ${await submit.isDisabled()}`);
  await expect(submit).toBeEnabled({ timeout: 3_000 });
});

test('E4: after a conflict on the hotel settings the page has the fresh data and the next save succeeds', async ({ page, browser }) => {
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto(`/settings/hotels/${hotelA}`);
  await expect(page.getByRole('heading', { name: 'Hoteleinstellungen' })).toBeVisible();

  // Someone else changes the name in the meantime.
  const other = await signedIn(browser, admin);
  await other.goto(`/settings/hotels/${hotelA}`);
  await other.getByRole('button', { name: 'Einstellungen bearbeiten' }).click();
  await other.locator('#edit-name').fill(`Test ${codeA} Neu`);
  await other.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(other.getByText(`Test ${codeA} Neu · Code ${codeA}`).first()).toBeVisible();
  await other.context().close();

  await page.getByRole('button', { name: 'Einstellungen bearbeiten' }).click();
  await page.locator('#edit-short').fill(`${codeA}-Kurz`);
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.getByText('Jemand anderes hat das inzwischen geändert. Die Seite zeigt jetzt den neuesten Stand.')).toBeVisible();

  // As the message says: the page shows the latest state; the person opens the form again and saves.
  await page.getByRole('dialog').getByRole('button', { name: 'Abbrechen' }).click();
  await page.getByRole('button', { name: 'Einstellungen bearbeiten' }).click();
  const shownName = await page.locator('#edit-name').inputValue();
  await page.locator('#edit-short').fill(`${codeA}-Kurz`);
  const answer = page.waitForResponse((r) => r.url().endsWith(`/api/v1/admin/units/${hotelA}`) && r.request().method() === 'PATCH');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  const second = await answer;
  console.log(`E4 observed: name in the form after the conflict "${shownName}"; second save ${second.status()}`);
  expect(shownName).toBe(`Test ${codeA} Neu`);
  expect(second.status()).toBe(200);
});

test('E5: after a conflict on the account edit the next save succeeds without a reload', async ({ page, browser }) => {
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto(`/settings/users/${conflictPerson.id}/rights`);
  await expect(page.getByRole('heading', { name: 'Rechte', exact: true })).toBeVisible();

  const other = await signedIn(browser, admin);
  await other.goto(`/settings/users/${conflictPerson.id}/rights`);
  await other.getByRole('button', { name: 'Konto bearbeiten' }).click();
  await other.locator('#account-first').fill('Edda-Maria');
  const saved = other.waitForResponse(
    (r) => r.url().endsWith(`/api/v1/admin/users/${conflictPerson.id}`) && r.request().method() === 'PATCH',
  );
  await other.getByRole('button', { name: 'Speichern', exact: true }).click();
  expect((await saved).status()).toBe(200);
  await other.context().close();

  await page.getByRole('button', { name: 'Konto bearbeiten' }).click();
  await page.locator('#account-last').fill('Konflikt-Neu');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(
    // Since review 02, F-03, the form is filled again and says so; it no longer asks for a reload.
    page.locator('dialog[open]').getByText('Jemand anderes hat das inzwischen geändert. Das Formular zeigt jetzt den neuesten Stand'),
  ).toBeVisible();

  // Without a reload: close, open again, save.
  await page.getByRole('button', { name: 'Abbrechen' }).click();
  await page.getByRole('button', { name: 'Konto bearbeiten' }).click();
  const shownFirst = await page.locator('#account-first').inputValue();
  await page.locator('#account-last').fill('Konflikt-Neu');
  const answer = page.waitForResponse(
    (r) => r.url().endsWith(`/api/v1/admin/users/${conflictPerson.id}`) && r.request().method() === 'PATCH',
  );
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  const second = await answer;
  console.log(`E5 observed: first name in the form after the conflict "${shownFirst}"; second save ${second.status()}`);
  expect(second.status()).toBe(200);
});

test('E7: ending a session that was already ended elsewhere just removes it from the list', async ({ page, browser }) => {
  const person = await signedIn(browser, sessionPerson);
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto(`/settings/users/${sessionPerson.id}/sessions`);
  const end = page.getByRole('button', { name: 'Beenden', exact: true });
  await expect(end).toHaveCount(1);
  await ownerQuery(`UPDATE sessions SET ended_at = now(), end_reason = 'ENDED_BY_ADMIN' WHERE user_id = $1 AND ended_at IS NULL`, [
    sessionPerson.id,
  ]);
  const answer = page.waitForResponse((r) => r.url().includes('/api/v1/admin/sessions/'));
  await end.click();
  console.log(`E7 already ended observed: status ${(await answer).status()}`);
  await expect(page.getByText('Keine aktiven Sitzungen.')).toBeVisible();
  await person.context().close();
});

test('E7: ending one session that the server refuses shows a message', async ({ page, browser }) => {
  const person = await signedIn(browser, sessionPerson);
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto(`/settings/users/${sessionPerson.id}/sessions`);
  await page.route('**/api/v1/admin/sessions/*/end', (route) =>
    route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'PERMISSION_DENIED', message: 'Not allowed.', details: [] } }),
    }),
  );
  const end = page.getByRole('button', { name: 'Beenden', exact: true });
  await expect(end).toHaveCount(1);
  const answer = page.waitForResponse((r) => r.url().includes('/api/v1/admin/sessions/'));
  await end.click();
  await answer;
  await expect(end).toBeEnabled();
  console.log(`E7 one observed: alerts "${await alerts(page).allInnerTexts()}", session row still shown: ${await end.count()}`);
  await expect(alerts(page)).toBeVisible({ timeout: 3_000 });
  await person.context().close();
});

test('E7: "end all sessions" that the server refuses shows a message', async ({ page, browser }) => {
  const person = await signedIn(browser, sessionPerson);
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto(`/settings/users/${sessionPerson.id}/sessions`);
  await page.route('**/api/v1/admin/users/*/sessions/end-all', (route) =>
    route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'PERMISSION_DENIED', message: 'Not allowed.', details: [] } }),
    }),
  );
  await page.getByRole('button', { name: 'Alle Sitzungen beenden' }).click();
  const answer = page.waitForResponse((r) => r.url().includes('/sessions/end-all'));
  await page.getByRole('dialog').getByRole('button', { name: 'Alle Sitzungen beenden' }).click();
  await answer;
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  console.log(
    `E7 all observed: alerts "${await alerts(page).allInnerTexts()}", status texts "${await page.getByRole('status').allInnerTexts()}"`,
  );
  await expect(alerts(page)).toBeVisible({ timeout: 3_000 });
  await person.context().close();
});

test('E8: a failed hotel switch returns the switcher to the previous hotel and says so', async ({ page }) => {
  await signIn(page, twoHotels.email);
  await welcome(page);
  const switcher = page.locator('header select');
  await expect(switcher).toBeVisible();
  const before = await switcher.inputValue();
  const target = before === hotelB ? hotelA : hotelB;
  await page.route('**/api/v1/session/active-unit', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.', details: [] } }),
    }),
  );
  const answer = page.waitForResponse((r) => r.url().includes('/api/v1/session/active-unit'));
  await switcher.selectOption(target);
  await answer;
  console.log(
    `E8 observed: before "${before}", after "${await switcher.inputValue()}" (target "${target}"), alerts ${await alerts(page).count()}`,
  );
  await expect(switcher).toHaveValue(before, { timeout: 3_000 });
  await expect(alerts(page)).toBeVisible();
});

test('E10: a reason longer than allowed is reported as too long, not as required', async ({ page }) => {
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto(`/settings/users/${longReason.id}/rights`);
  await page.getByRole('button', { name: 'Deaktivieren' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Grund *').fill('x'.repeat(501));
  const answer = page.waitForResponse((r) => r.url().includes(`/admin/users/${longReason.id}/deactivate`));
  await dialog.getByRole('button', { name: 'Deaktivieren' }).click();
  const response = await answer;
  const error = page.locator('#account-reason-error');
  await expect(error).toBeVisible();
  console.log(
    `E10 deactivate observed: status ${response.status()} ${(await response.text()).slice(0, 160)}; under the field "${await error.innerText()}"`,
  );
  const [account] = await rows<{ status: string }>('SELECT status FROM users WHERE id = $1', [longReason.id]);
  expect(account?.status).toBe('ACTIVE');
  await expect(error).not.toHaveText('Pflichtfeld');
});

test('E10: a too long reason for switching a module off is reported at the field', async ({ page }) => {
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto(`/settings/hotels/${hotelB}`);
  const roster = page.getByRole('listitem').filter({ hasText: 'Dienstplan & Zeit' });
  const toggle = page.getByRole('switch', { name: 'Dienstplan & Zeit eingeschaltet' });
  await toggle.click();
  await expect(roster.getByText('Test', { exact: true })).toBeVisible();
  await toggle.click();
  const confirm = page.getByRole('dialog');
  await confirm.getByLabel('Grund *').fill('y'.repeat(501));
  const answer = page.waitForResponse((r) => r.url().includes(`/admin/units/${hotelB}/modules/`));
  await confirm.getByRole('button', { name: 'Ausschalten' }).click();
  const response = await answer;
  await expect(alerts(page).or(page.locator('#off-reason-error')).first()).toBeVisible();
  console.log(
    `E10 module off observed: status ${response.status()}; under the field "${(await page.locator('#off-reason-error').allInnerTexts()).join()}"; ` +
      `page alerts "${await alerts(page).allInnerTexts()}"; dialog open ${await page.locator('dialog[open]').count()}`,
  );
  await expect(page.locator('#off-reason-error')).toBeVisible({ timeout: 3_000 });
  await expect(page.locator('#off-reason-error')).not.toHaveText('Pflichtfeld');
});

test('switching a module off needs a reason: empty and blank are refused, the module stays on', async ({ page }) => {
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto(`/settings/hotels/${hotelA}`);
  const roster = page.getByRole('listitem').filter({ hasText: 'Dienstplan & Zeit' });
  const toggle = page.getByRole('switch', { name: 'Dienstplan & Zeit eingeschaltet' });
  await toggle.click();
  await expect(roster.getByText('Test', { exact: true })).toBeVisible();
  await toggle.click();
  const confirm = page.getByRole('dialog');
  await confirm.getByRole('button', { name: 'Ausschalten' }).click();
  await expect(confirm.locator('#off-reason-error')).toHaveText('Pflichtfeld');
  await confirm.getByLabel('Grund *').fill('   ');
  await confirm.getByRole('button', { name: 'Ausschalten' }).click();
  await expect(confirm.locator('#off-reason-error')).toHaveText('Pflichtfeld');
  await confirm.getByRole('button', { name: 'Abbrechen' }).click();
  await page.reload();
  await expect(roster.getByText('Test', { exact: true })).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
});

test('a hotel with a code that exists already: the message is at the code and the sheet stays open', async ({ page }) => {
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto('/settings/hotels');
  await page.getByRole('button', { name: 'Neues Hotel anlegen' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Name *', { exact: true }).fill('Doppeltes Hotel');
  await sheet.getByLabel('Kurzname *').fill('Doppelt');
  await sheet.getByLabel('Code *', { exact: true }).fill('pot');
  await sheet.getByRole('button', { name: 'Anlegen', exact: true }).click();
  await expect(sheet.locator('#hotel-code-error')).toHaveText('Diesen Code nutzt bereits eine andere Einheit.');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByLabel('Name *', { exact: true })).toHaveValue('Doppeltes Hotel');
  await expect(page).toHaveURL(/\/settings\/hotels$/);
});

test('an account with an address that exists already: the message is at the address and the sheet stays open', async ({ page }) => {
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto('/settings/users');
  await page.getByRole('button', { name: 'Benutzer anlegen' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Vorname *').fill('Doppelt');
  await sheet.getByLabel('Nachname *').fill('Adresse');
  await sheet.getByLabel('E-Mail *').fill(statusPerson.email);
  await sheet.getByLabel('Erste Rolle *').selectOption({ label: 'Abteilungsleitung (DH)' });
  await sheet.getByRole('checkbox', { name: `Test ${codeA}` }).check();
  await sheet.getByRole('button', { name: 'Konto anlegen' }).click();
  await expect(sheet.locator('#user-email-error')).toHaveText('Mit dieser Adresse gibt es bereits ein Konto.');
  await expect(sheet).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/users$/);
});

test('a double click on "create" makes one hotel', async ({ page }) => {
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto('/settings/hotels');
  let puts = 0;
  page.on('request', (r) => {
    if (r.method() === 'PUT' && r.url().includes('/api/v1/admin/units/')) puts += 1;
  });
  await page.getByRole('button', { name: 'Neues Hotel anlegen' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Name *', { exact: true }).fill('Doppelklick Hotel');
  await sheet.getByLabel('Kurzname *').fill('Doppelklick');
  await sheet.getByLabel('Code *', { exact: true }).fill((await freshCode('RD')).toLowerCase());
  await sheet.getByRole('button', { name: 'Anlegen', exact: true }).dblclick();
  await expect(page.getByRole('heading', { name: 'Hoteleinstellungen' })).toBeVisible();
  const units = await rows<{ id: string }>(`SELECT id FROM units WHERE name = 'Doppelklick Hotel'`);
  console.log(`double click hotel observed: ${puts} create request(s), ${units.length} hotel(s)`);
  expect(units).toHaveLength(1);
  expect(puts).toBe(1);
});

test('a double click on "create account" makes one account', async ({ page }) => {
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto('/settings/users');
  let puts = 0;
  page.on('request', (r) => {
    if (r.method() === 'PUT' && r.url().includes('/api/v1/admin/users/')) puts += 1;
  });
  await page.getByRole('button', { name: 'Benutzer anlegen' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Vorname *').fill('Doppel');
  await sheet.getByLabel('Nachname *').fill('Klick');
  await sheet.getByLabel('E-Mail *').fill('doppel.klick@example.test');
  await sheet.getByLabel('Erste Rolle *').selectOption({ label: 'Abteilungsleitung (DH)' });
  await sheet.getByRole('checkbox', { name: `Test ${codeA}` }).check();
  await sheet.getByRole('button', { name: 'Konto anlegen' }).dblclick();
  await expect(page.getByRole('heading', { name: 'Rechte', exact: true })).toBeVisible();
  const accounts = await rows<{ id: string }>(`SELECT id FROM users WHERE email = 'doppel.klick@example.test'`);
  console.log(`double click account observed: ${puts} create request(s), ${accounts.length} account(s)`);
  expect(accounts).toHaveLength(1);
  expect(puts).toBe(1);
});

test('deactivating a person changes the buttons offered; reactivating needs a reason', async ({ page }) => {
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto(`/settings/users/${statusPerson.id}/rights`);
  await expect(page.getByRole('button', { name: 'Deaktivieren' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Link zum Zurücksetzen senden' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reaktivieren' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Deaktivieren' }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Grund *').fill('Ausgeschieden');
  await dialog.getByRole('button', { name: 'Deaktivieren' }).click();
  await expect(page.getByText('Deaktiviert', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reaktivieren' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Deaktivieren' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Link zum Zurücksetzen senden' })).toHaveCount(0);

  // The person can no longer sign in.
  const other = await page.context().browser()!.newContext({ locale: 'de-DE' });
  const theirs = await other.newPage();
  await signIn(theirs, statusPerson.email);
  await expect(theirs.getByText('Konto deaktiviert')).toBeVisible();
  await expect(theirs).toHaveURL(/\/login/);
  await other.close();

  await page.getByRole('button', { name: 'Reaktivieren' }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Konto reaktivieren?' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Reaktivieren' }).click();
  await expect(dialog.locator('#account-reason-error')).toHaveText('Pflichtfeld');
  await dialog.getByLabel('Grund *').fill('   ');
  await dialog.getByRole('button', { name: 'Reaktivieren' }).click();
  await expect(dialog.locator('#account-reason-error')).toHaveText('Pflichtfeld');
  await dialog.getByLabel('Grund *').fill('Wieder eingestellt');
  await dialog.getByRole('button', { name: 'Reaktivieren' }).click();
  await expect(page.getByText('Deaktiviert', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Deaktivieren' })).toBeVisible();
  const [account] = await rows<{ status: string }>('SELECT status FROM users WHERE id = $1', [statusPerson.id]);
  expect(account?.status).toBe('ACTIVE');
});

// Review 02, F-03: after "someone else changed this" the open form must not send its old values with
// the new version. Both tests press Save a second time without touching the form.
test('F-03 (review 02): Save pressed again after a conflict on the hotel settings keeps the other person’s change', async ({
  page,
  browser,
}) => {
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto(`/settings/hotels/${hotelB}`);
  await expect(page.getByRole('heading', { name: 'Hoteleinstellungen' })).toBeVisible();

  const other = await signedIn(browser, admin);
  await other.goto(`/settings/hotels/${hotelB}`);
  await other.getByRole('button', { name: 'Einstellungen bearbeiten' }).click();
  await other.locator('#edit-name').fill(`Test ${codeB} Fremd`);
  await other.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(other.getByText(`Test ${codeB} Fremd · Code ${codeB}`).first()).toBeVisible();
  await other.context().close();

  await page.getByRole('button', { name: 'Einstellungen bearbeiten' }).click();
  await page.locator('#edit-short').fill(`${codeB}-Zwei`);
  const patch = () => page.waitForResponse((r) => r.url().endsWith(`/api/v1/admin/units/${hotelB}`) && r.request().method() === 'PATCH');
  const first = patch();
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  expect((await first).status()).toBe(409);
  await expect(page.getByText('Jemand anderes hat das inzwischen geändert. Die Seite zeigt jetzt den neuesten Stand.')).toBeVisible();
  // The open form now shows the other person's name.
  await expect(page.locator('#edit-name')).toHaveValue(`Test ${codeB} Fremd`);

  const second = patch();
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await second;
  const [unit] = await rows<{ name: string }>('SELECT name FROM units WHERE id = $1', [hotelB]);
  expect(unit?.name).toBe(`Test ${codeB} Fremd`);
});

test('F-03 (review 02): Save pressed again after a conflict on the account edit keeps the other person’s change', async ({
  page,
  browser,
}) => {
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto(`/settings/users/${overwritePerson.id}/rights`);
  await expect(page.getByRole('heading', { name: 'Rechte', exact: true })).toBeVisible();

  const patch = (on: Page) =>
    on.waitForResponse((r) => r.url().endsWith(`/api/v1/admin/users/${overwritePerson.id}`) && r.request().method() === 'PATCH');
  const other = await signedIn(browser, admin);
  await other.goto(`/settings/users/${overwritePerson.id}/rights`);
  await other.getByRole('button', { name: 'Konto bearbeiten' }).click();
  await other.locator('#account-first').fill('Olga-Maria');
  const saved = patch(other);
  await other.getByRole('button', { name: 'Speichern', exact: true }).click();
  expect((await saved).status()).toBe(200);
  await other.context().close();

  await page.getByRole('button', { name: 'Konto bearbeiten' }).click();
  await page.locator('#account-last').fill('Vorrang-Neu');
  const first = patch(page);
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  expect((await first).status()).toBe(409);
  await expect(page.locator('dialog[open]').getByText('Jemand anderes hat das inzwischen geändert.')).toBeVisible();
  await expect(page.locator('#account-first')).toHaveValue('Olga-Maria');

  const second = patch(page);
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await second;
  const [account] = await rows<{ first_name: string }>('SELECT first_name FROM users WHERE id = $1', [overwritePerson.id]);
  expect(account?.first_name).toBe('Olga-Maria');
});
