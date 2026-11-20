// Review check E2 on a desktop viewport: an enabled clickable control shows the pointer cursor.
// The values are read once in beforeAll; each control is its own test, so the result is per control.
import { expect, test, type Locator } from '@playwright/test';
import { config } from 'dotenv';
import { resolve } from 'node:path';
import pg from 'pg';
import { PASSWORD } from './helpers';

config({ path: resolve(import.meta.dirname, '../../../.env.test'), quiet: true });

const cursors: Record<string, string> = {};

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

async function freshCode(prefix: string): Promise<string> {
  const taken = new Set((await rows<{ code: string }>('SELECT code FROM units')).map((r) => r.code));
  const free = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => `${prefix}${c}`).find((code) => !taken.has(code));
  if (!free) throw new Error(`no free hotel code with ${prefix}`);
  return free;
}

const cursorOf = async (control: Locator): Promise<string> => {
  await expect(control).toBeVisible();
  await expect(control).toBeEnabled();
  return control.evaluate((el) => getComputedStyle(el).cursor);
};

test.beforeAll(async ({ browser }) => {
  test.setTimeout(60_000);
  const testing = await import('@elisapart/core/testing');
  const code = await freshCode('RC');
  const hotel = await testing.createUnit(code);
  await testing.createUnit(await freshCode('RC'));
  const admin = await testing.createUserWithPassword(PASSWORD);
  await testing.assignRole(admin.id, 'SA');

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'de-DE', isMobile: false, hasTouch: false });
  const page = await context.newPage();
  await page.goto('/login');
  await page.locator('#email').fill(admin.email);
  await page.locator('#password').fill(PASSWORD);
  const signInButton = page.getByRole('button', { name: 'Anmelden', exact: true });
  cursors['sign-in button (/login)'] = await cursorOf(signInButton);
  await signInButton.click();
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();

  cursors['account-menu trigger'] = await cursorOf(page.getByRole('button', { name: 'Konto-Menü' }));
  cursors['hotel switcher select'] = await cursorOf(page.locator('header select'));
  cursors['sidebar link (for comparison)'] = await cursorOf(page.locator('aside a[href="/settings/hotels"]'));

  await page.goto('/settings/hotels');
  const action = page.getByRole('button', { name: 'Neues Hotel anlegen' });
  cursors['page action button (Neues Hotel anlegen)'] = await cursorOf(action);
  await action.click();
  const sheet = page.locator('dialog[open]');
  cursors["sheet's close button"] = await cursorOf(sheet.getByRole('button', { name: 'Schließen' }));
  await sheet.getByRole('button', { name: 'Schließen' }).click();
  await expect(sheet).toHaveCount(0);

  await page.goto(`/settings/hotels/${hotel}`);
  cursors['module switch (hotel settings)'] = await cursorOf(page.getByRole('switch', { name: 'Dienstplan & Zeit eingeschaltet' }));

  await page.goto('/settings/users');
  await page.getByRole('button', { name: 'Benutzer anlegen' }).click();
  const box = page.locator('dialog[open]').getByRole('checkbox', { name: `Test ${code}` });
  cursors['checkbox (user sheet)'] = await cursorOf(box);
  const label = box.locator('xpath=ancestor::label[1]');
  await expect(label).toBeVisible();
  cursors['label of that checkbox'] = await label.evaluate((el) => getComputedStyle(el).cursor);
  console.log(`E2 observed cursors: ${JSON.stringify(cursors)}`);
  await context.close();
  const core = await import('@elisapart/core');
  await core.disconnectDb();
});

const expectPointer = (name: string) => expect(cursors[name], name).toBe('pointer');

test('E2: a link shows the pointer cursor (browser default, for comparison)', () => {
  expectPointer('sidebar link (for comparison)');
});

// KNOWN-ISSUE: no pointer cursor on buttons, switches, selects, checkboxes and labels
test('E2: the sign-in button shows the pointer cursor', () => {
  test.fail();
  expectPointer('sign-in button (/login)');
});

// KNOWN-ISSUE: no pointer cursor on buttons, switches, selects, checkboxes and labels
test('E2: a page action button shows the pointer cursor', () => {
  test.fail();
  expectPointer('page action button (Neues Hotel anlegen)');
});

// KNOWN-ISSUE: no pointer cursor on buttons, switches, selects, checkboxes and labels
test("E2: a sheet's close button shows the pointer cursor", () => {
  test.fail();
  expectPointer("sheet's close button");
});

// KNOWN-ISSUE: no pointer cursor on buttons, switches, selects, checkboxes and labels
test('E2: a module switch shows the pointer cursor', () => {
  test.fail();
  expectPointer('module switch (hotel settings)');
});

// KNOWN-ISSUE: no pointer cursor on buttons, switches, selects, checkboxes and labels
test('E2: the account-menu trigger shows the pointer cursor', () => {
  test.fail();
  expectPointer('account-menu trigger');
});

// KNOWN-ISSUE: no pointer cursor on buttons, switches, selects, checkboxes and labels
test('E2: the hotel switcher shows the pointer cursor', () => {
  test.fail();
  expectPointer('hotel switcher select');
});

// KNOWN-ISSUE: no pointer cursor on buttons, switches, selects, checkboxes and labels
test('E2: a checkbox shows the pointer cursor', () => {
  test.fail();
  expectPointer('checkbox (user sheet)');
});

// KNOWN-ISSUE: no pointer cursor on buttons, switches, selects, checkboxes and labels
test("E2: a checkbox's label shows the pointer cursor", () => {
  test.fail();
  expectPointer('label of that checkbox');
});
