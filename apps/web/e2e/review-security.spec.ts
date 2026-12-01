// Review checks (findings E1, E6, E9) and access flows: a restricted session and forged prefetch
// headers, a session that ends or locks while a sheet is open, pages that do not exist, a person with
// rights in one hotel only, and an employee typing the address of each administration page.
// Fixtures of its own are made in beforeAll, so the file runs alone and inside the whole suite.
import { expect, test, type Page } from '@playwright/test';
import { config } from 'dotenv';
import { resolve } from 'node:path';
import pg from 'pg';
import { fixtures, ownerQuery, PASSWORD, signIn } from './helpers';

config({ path: resolve(import.meta.dirname, '../../../.env.test'), quiet: true });

interface Account {
  id: string;
  email: string;
}
let hotelA = '';
let hotelB = '';
let codeA = '';
let codeB = '';
let restricted: Account;
let admin: Account;
let director: Account;
let employee: Account;
let marker: Account;
let office: Account;

/** Rows as the database owner in system scope (row-level security is forced). */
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
  codeA = await freshCode('RS');
  hotelA = await testing.createUnit(codeA);
  codeB = await freshCode('RS');
  hotelB = await testing.createUnit(codeB);
  // A Super Admin whose account needs a passkey: signed in with the password only, the session is restricted.
  restricted = await named(await testing.createUserWithPassword(PASSWORD, { passkeyRequired: true }), 'Rhea', 'Beschraenkt');
  await testing.assignRole(restricted.id, 'SA');
  admin = await named(await testing.createUserWithPassword(PASSWORD), 'Sarah', 'Pruefung');
  await testing.assignRole(admin.id, 'SA');
  director = await named(await testing.createUserWithPassword(PASSWORD), 'Dora', 'Einhotel');
  await testing.assignRole(director.id, 'LA', hotelA);
  employee = await named(await testing.createUserWithPassword(PASSWORD), 'Emil', 'Ohnerecht');
  await testing.assignRole(employee.id, 'EMP', hotelA);
  // A payroll office account as the product makes it: a passkey is required, only a password exists yet.
  office = await named(
    await testing.createUserWithPassword(PASSWORD, { kind: 'PAYROLL_OFFICE', passkeyRequired: true }),
    'Petra',
    'Lohnbuero',
  );
  await testing.assignRole(office.id, 'PO', hotelA);
  // Someone whose address must never reach a restricted session.
  marker = await named(await testing.createUserWithPassword(PASSWORD), 'Mara', 'Geheimadresse');
  await testing.assignRole(marker.id, 'EMP', hotelB);
});

test.afterAll(async () => {
  const core = await import('@elisapart/core');
  await core.disconnectDb();
});

/** Messages on the page; Next's route announcer also has role=alert and is left out. */
const alerts = (page: Page) => page.locator('[role="alert"]:not(#__next-route-announcer__)');
const welcome = (page: Page) => expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();

test('E1: a restricted session stays on the security page, also with prefetch headers sent by hand', async ({ page }) => {
  await signIn(page, restricted.email);
  await expect(page).toHaveURL(/\/account\/security$/);

  // A normal visit to a page the Super Admin role can open goes back to the security page.
  await page.goto('/settings/users');
  await expect(page).toHaveURL(/\/account\/security$/);
  const plain = await page.request.get('/settings/users', { maxRedirects: 0 });

  // The same request with the two headers.
  const forged = await page.request.get('/settings/users', {
    maxRedirects: 0,
    headers: { 'next-router-prefetch': '1', 'x-pathname': '/account/security' },
  });
  const body = await forged.text();
  // The same as a router request (RSC payload), for the record.
  const forgedRsc = await page.request.get('/settings/users', {
    maxRedirects: 0,
    headers: { 'next-router-prefetch': '1', 'x-pathname': '/account/security', rsc: '1' },
  });
  const rscBody = await forgedRsc.text();
  console.log(
    `E1 observed: plain ${plain.status()} location=${plain.headers().location ?? '-'}; ` +
      `forged ${forged.status()} location=${forged.headers().location ?? '-'} bytes=${body.length} ` +
      `heading=${body.includes('Benutzer &amp; Konten') || body.includes('Benutzer & Konten')} otherAddress=${body.includes(marker.email)} ` +
      `otherName=${body.includes('Mara Geheimadresse')}; ` +
      `forged+rsc ${forgedRsc.status()} bytes=${rscBody.length} otherAddress=${rscBody.includes(marker.email)}`,
  );

  expect(plain.status()).toBeGreaterThanOrEqual(300);
  expect(plain.status()).toBeLessThan(400);
  expect(plain.headers().location).toContain('/account/security');
  expect(body).not.toContain(marker.email);
  expect(forged.status()).toBeGreaterThanOrEqual(300);
  expect(forged.status()).toBeLessThan(400);
  expect(forged.headers().location).toContain('/account/security');
});

// Review 01, F-03: what the review did not cover. Every page address, for both kinds of restricted
// session, with the two headers that used to open the page.
for (const who of ['a Super Admin', 'a payroll office account'] as const) {
  test(`E1: ${who} that still needs a passkey gets no page but the security page, whatever headers are sent`, async ({ page }) => {
    const account = who === 'a Super Admin' ? restricted : office;
    await signIn(page, account.email);
    await expect(page).toHaveURL(/\/account\/security$/);
    const addresses = [
      '/',
      '/settings/hotels',
      `/settings/hotels/${hotelA}`,
      '/settings/rollout',
      '/settings/users',
      `/settings/users/${marker.id}/rights`,
      `/settings/users/${marker.id}/sessions`,
      '/settings/roles',
      '/settings/group',
      '/settings/support',
      '/settings/view-as',
    ];
    const forgeries: Record<string, string>[] = [
      {},
      { 'next-router-prefetch': '1', 'x-pathname': '/account/security' },
      { 'next-router-prefetch': '1', 'x-pathname': '/account/security', rsc: '1' },
      { purpose: 'prefetch', 'x-pathname': '/account/security' },
    ];
    for (const address of addresses) {
      for (const headers of forgeries) {
        const response = await page.request.get(address, { maxRedirects: 0, headers });
        const body = await response.text();
        const label = `${address} ${JSON.stringify(headers)}`;
        expect(body, label).not.toContain(marker.email);
        expect(body, label).not.toContain('Mara Geheimadresse');
        // A page answers with a redirect; a router request carries the redirect inside its payload.
        if (!headers.rsc) {
          expect(response.status(), label).toBeGreaterThanOrEqual(300);
          expect(response.status(), label).toBeLessThan(400);
          expect(response.headers().location, label).toContain('/account/security');
        }
      }
    }
    // The security page itself still opens.
    const own = await page.request.get('/account/security', { maxRedirects: 0 });
    expect(own.status()).toBe(200);
  });
}

test('E6: the session locks while a sheet is open; saving leads to the lock screen', async ({ page }) => {
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto('/settings/hotels');
  await page.getByRole('button', { name: 'Neues Hotel anlegen' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Name *', { exact: true }).fill('Gesperrt Hotel');
  await sheet.getByLabel('Kurzname *').fill('Gesperrt');
  await sheet.getByLabel('Code *', { exact: true }).fill('XQL');
  await ownerQuery(`UPDATE sessions SET last_activity_at = now() - interval '20 minutes' WHERE user_id = $1 AND ended_at IS NULL`, [
    admin.id,
  ]);
  const answer = page.waitForResponse((r) => r.url().includes('/api/v1/admin/units/') && r.request().method() === 'PUT');
  await sheet.getByRole('button', { name: 'Anlegen', exact: true }).click();
  const response = await answer;
  await expect(alerts(page).or(page.locator('#hotel-code-error')).first()).toBeVisible();
  console.log(
    `E6 locked observed: status ${response.status()} ${(await response.text().catch(() => '(the page has left)')).slice(0, 120)}; url ${page.url()}; shown: ${await alerts(page).allInnerTexts()}`,
  );
  await expect(page).toHaveURL(/\/lock/);
});

test('E6: the session ends while a sheet is open; saving leads to sign-in', async ({ page }) => {
  await signIn(page, admin.email);
  await welcome(page);
  await page.goto('/settings/hotels');
  await page.getByRole('button', { name: 'Neues Hotel anlegen' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Name *', { exact: true }).fill('Beendet Hotel');
  await sheet.getByLabel('Kurzname *').fill('Beendet');
  await sheet.getByLabel('Code *', { exact: true }).fill('XQE');
  await ownerQuery(`UPDATE sessions SET ended_at = now(), end_reason = 'ENDED_BY_ADMIN' WHERE user_id = $1 AND ended_at IS NULL`, [
    admin.id,
  ]);
  const answer = page.waitForResponse((r) => r.url().includes('/api/v1/admin/units/') && r.request().method() === 'PUT');
  await sheet.getByRole('button', { name: 'Anlegen', exact: true }).click();
  const response = await answer;
  await expect(alerts(page).first()).toBeVisible();
  console.log(
    `E6 ended observed: status ${response.status()} ${(await response.text().catch(() => '(the page has left)')).slice(0, 120)}; url ${page.url()}; shown: ${await alerts(page).allInnerTexts()}`,
  );
  await expect(page).toHaveURL(/\/login/);
});

test('E9: an unknown hotel shows a not-found page inside the portal, with a way back', async ({ page }) => {
  await signIn(page, admin.email);
  await welcome(page);
  const response = await page.goto('/settings/hotels/0b9f3c2e-7a41-4d8e-9c55-3f2a1b6d7e80');
  expect(response?.status()).toBe(404);
  console.log(
    `E9 unknown hotel observed: status ${response?.status()}; text "${(await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 160)}"; ` +
      `links ${await page.locator('a').count()}; navigation ${await page.getByRole('navigation').count()}`,
  );
  await expect(page.getByRole('heading', { name: 'Hoteleinstellungen' })).toHaveCount(0);
  // The portal's navigation stays (on the phone the top tabs), so the person can go home.
  await expect(page.locator('nav[aria-label="Hauptnavigation"]:visible')).toBeVisible();
  await page.locator('a[href="/"]:visible').first().click();
  await welcome(page);
});

// Changed with the review 05 fixes (part 5, the page guard on the five pages beside the menu entries): Support
// access is a section of the menu, so a person without the right gets "no access" (rule EP-1), still with a way back.
test('E9: a person without the right sees "no access" for support access, with a way back', async ({ page }) => {
  await signIn(page, employee.email);
  await welcome(page);
  const response = await page.goto('/settings/support');
  expect(response?.status()).toBe(403);
  await expect(page.getByRole('heading', { name: 'Kein Zugriff', exact: true })).toBeVisible();
  console.log(
    `E9 support observed: status ${response?.status()}; text "${(await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 160)}"; ` +
      `links ${await page.locator('a').count()}; navigation ${await page.getByRole('navigation').count()}`,
  );
  await expect(page.getByRole('heading', { name: 'Support-Zugang' })).toHaveCount(0);
  // The portal's navigation stays (on the phone the top tabs), so the person can go home.
  await expect(page.locator('nav[aria-label="Hauptnavigation"]:visible')).toBeVisible();
  await page.locator('a[href="/"]:visible').first().click();
  await welcome(page);
});

test('the not-found page speaks the portal language (German)', async ({ page }) => {
  await signIn(page, employee.email);
  await welcome(page);
  // A single record the person may not open stays "not found" (the support page answers "no access" since part 5).
  const response = await page.goto(`/settings/hotels/${hotelA}`);
  expect(response?.status()).toBe(404);
  const main = page.locator('main');
  console.log(`not-found text observed: "${(await main.innerText()).replace(/\s+/g, ' ')}"`);
  await expect(main).not.toContainText('This page could not be found');
  await expect(main).toContainText(/nicht gefunden|gibt es nicht/i);
});

test('a person with rights in one hotel sees only that hotel, and the other hotel does not exist for them', async ({ page }) => {
  await signIn(page, director.email);
  await welcome(page);
  await page.goto('/settings/hotels');
  await expect(page.getByRole('heading', { name: 'Hotels & Zentrale' })).toBeVisible();
  await expect(page.locator('a:visible', { hasText: `Test ${codeA}` })).toBeVisible();
  await expect(page.locator('a:visible', { hasText: `Test ${codeB}` })).toHaveCount(0);
  await expect(page.locator('a:visible', { hasText: 'Test POT' })).toHaveCount(0);
  await expect(page.getByText(`Test ${codeB}`)).toHaveCount(0);

  const own = await page.goto(`/settings/hotels/${hotelA}`);
  expect(own?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Hoteleinstellungen' })).toBeVisible();

  const other = await page.goto(`/settings/hotels/${hotelB}`);
  expect(other?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Hoteleinstellungen' })).toHaveCount(0);
  await expect(page.getByText(`Test ${codeB}`)).toHaveCount(0);
});

// Changed with slice 2a (rule EP-1, decision D-5): a section of the menu the person holds no right for
// answers "no access" (403) and names the section, never a record; every single record and every
// other address stays "not found". Changed with the review 05 fixes (part 5): Rollout, Roles & profiles, Group
// structure, Support access and View as user carry the page guard too, so they answer "no access".
test('an employee without administration rights gets "no access" for a section and "not found" for everything else', async ({ page }) => {
  const { admin: superAdmin } = fixtures();
  await signIn(page, employee.email);
  await welcome(page);
  const addresses = [
    '/settings/hotels',
    `/settings/hotels/${hotelA}`,
    '/settings/rollout',
    '/settings/users',
    `/settings/users/${superAdmin.id}/rights`,
    `/settings/users/${superAdmin.id}/sessions`,
    `/settings/users/${employee.id}/rights`,
    '/settings/roles',
    '/settings/group',
    '/settings/support',
    '/settings/view-as',
  ];
  const seen: string[] = [];
  for (const address of addresses) {
    const response = await page.goto(address);
    seen.push(`${address} ${response?.status()}`);
    expect
      .soft(response?.status(), address)
      .toBe(
        [
          '/settings/hotels',
          '/settings/users',
          '/settings/rollout',
          '/settings/roles',
          '/settings/group',
          '/settings/support',
          '/settings/view-as',
        ].includes(address)
          ? 403
          : 404,
      );
    // Nothing of another person's data reaches the page.
    expect.soft(await page.content(), address).not.toContain(superAdmin.email);
  }
  console.log(`employee addresses: ${seen.join('; ')}`);
  // The session is still a normal one afterwards.
  await page.goto('/');
  await welcome(page);
});
