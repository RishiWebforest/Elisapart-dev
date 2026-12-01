// View as user (SA-14) beyond the existing flow: the banner is on every page during a view, and a
// change the viewed person's screen offers (the absence display) is refused with a visible message.
import { expect, test, type Page } from '@playwright/test';
import { config } from 'dotenv';
import { resolve } from 'node:path';
import pg from 'pg';
import { PASSWORD, pick, signIn } from './helpers';

config({ path: resolve(import.meta.dirname, '../../../.env.test'), quiet: true });

interface Account {
  id: string;
  email: string;
}
let hotel = '';
let code = '';
let admin: Account;
let target = '';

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
  const free = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => `${prefix}${c}`).find((c) => !taken.has(c));
  if (!free) throw new Error(`no free hotel code with ${prefix}`);
  return free;
}

test.beforeAll(async () => {
  const core = await import('@elisapart/core');
  const testing = await import('@elisapart/core/testing');
  code = await freshCode('RV');
  hotel = await testing.createUnit(code);
  admin = await testing.createUserWithPassword(PASSWORD);
  await testing.assignRole(admin.id, 'SA');
  // The person viewed: an employee who may see the hotel settings and set the hotel's own settings.
  target = await testing.createUser();
  await testing.system((tx) =>
    tx.user.update({ where: { id: target }, data: { firstName: 'Paula', lastName: 'Probe', displayName: 'Paula Probe' } }),
  );
  await testing.assignRole(target, 'EMP', hotel);
  await testing.system((tx) =>
    tx.permissionOverride.createMany({
      data: ['admin.settings_view', 'admin.settings_unit'].map((permissionKey) => ({
        id: core.newId(),
        userId: target,
        permissionKey,
        effect: 'GRANT' as const,
        recordScope: 'ALL' as const,
        scopeType: 'UNIT' as const,
        scopeUnitId: hotel,
        reason: 'Vertretung',
        validTo: new Date(Date.now() + 30 * 86_400_000),
        grantedById: admin.id,
      })),
    }),
  );
});

test.afterAll(async () => {
  const core = await import('@elisapart/core');
  await core.disconnectDb();
});

const banner = (page: Page) => page.getByText('Sie sehen das Portal als Paula Probe · nur ansehen · wird protokolliert');

async function startView(page: Page) {
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/settings/view-as');
  await pick(page, page.getByLabel('Person *'), 'Paula Probe');
  await expect(page.getByLabel('Person *')).toHaveText(`Paula Probe · Mitarbeiter · ${code}`);
  await page.getByLabel('Grund *').fill('Prüfung der Banner');
  await page.getByRole('button', { name: 'Ansicht starten' }).click();
  await expect(banner(page)).toBeVisible();
}

async function endView(page: Page) {
  await page.goto('/settings/view-as');
  await page.getByRole('button', { name: 'Ansicht beenden' }).first().click();
  await expect(page.getByText('Ansicht beendet')).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
}

test('during a view the banner is on every page the person can open, and a change is refused with a message', async ({ page }) => {
  await startView(page);
  for (const address of ['/', '/settings/view-as', '/settings/hotels', `/settings/hotels/${hotel}`, '/account/security']) {
    const response = await page.goto(address);
    expect.soft(response?.status(), address).toBe(200);
    await expect.soft(banner(page), address).toBeVisible();
  }

  // The absence display is a change the person's screen offers; pressing it is refused.
  await page.goto(`/settings/hotels/${hotel}`);
  const sick = page.getByRole('radio', { name: '„Krank“' });
  const absent = page.getByRole('radio', { name: '„Abwesend“' });
  const before = await sick.isChecked();
  await (before ? absent : sick).click();
  // Review 05 fixes, part 5: the refusal shows next to the choice, in its own panel.
  await expect(
    page
      .locator('section', { has: sick })
      .getByText('In der Ansicht als andere Person lässt sich nichts ändern. Beenden Sie die Ansicht zuerst.'),
  ).toBeVisible();
  await expect(banner(page)).toBeVisible();
  await page.reload();
  await expect(sick).toBeChecked({ checked: before });
  const stored = await rows(`SELECT id FROM settings WHERE key = 'absence.colleagueDisplay' AND unit_id = $1`, [hotel]);
  expect(stored).toHaveLength(0);

  await endView(page);
});

test('during a view the banner stays on a page the person cannot open', async ({ page }) => {
  await startView(page);
  try {
    const response = await page.goto('/settings/users');
    // A section the viewed person has no right for: "no access" (403) since slice 2a.
    expect(response?.status()).toBe(403);
    console.log(`view-as not-found page: banner shown ${await banner(page).count()}`);
    await expect(banner(page)).toBeVisible({ timeout: 3_000 });
  } finally {
    await endView(page);
  }
});
