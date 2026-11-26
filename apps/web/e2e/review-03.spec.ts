// Review 03 (25 Nov 2026): the points that only show on a screen. Each test asserts the correct
// behaviour and is declared with `test.fail`, because it fails today for the defect named in the
// KNOWN-ISSUE line above it (docs/KNOWN-ISSUES.md, "Review 03"). Fixtures of its own are made in the
// tests; nothing here depends on another file.
import { expect, test, type Page } from '@playwright/test';
import { config } from 'dotenv';
import { resolve } from 'node:path';
import pg from 'pg';
import { dayFromToday, fixtures, signIn } from './helpers';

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

async function asAdmin(page: Page): Promise<void> {
  await signIn(page, fixtures().admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
}

const NOT_FOUND = 'Seite nicht gefunden';

// Fixed with slice 2a (rule LS-2, review 03 F-15).
test('an address with something that only looks like an id shows "page not found"', async ({ page }) => {
  await asAdmin(page);
  await page.goto(`/tasks/${'a'.repeat(36)}`);
  await expect(page.getByRole('heading', { name: NOT_FOUND })).toBeVisible({ timeout: 5000 });
  await page.goto(`/admin/employees/${'-'.repeat(36)}`);
  await expect(page.getByRole('heading', { name: NOT_FOUND })).toBeVisible({ timeout: 5000 });
});

// Fixed with slice 2a (rule LS-2, review 03 F-15).
test('a page number of 20 digits in the address still shows the list', async ({ page }) => {
  await asAdmin(page);
  await page.goto('/admin/employees?page=100000000000000000000');
  await expect(page.getByRole('heading', { name: 'Mitarbeiter', exact: true })).toBeVisible({ timeout: 5000 });
});

// Fixed with slice 2a (rule LS-2): a page past the end shows the last page.
test('a page number past the last page does not say "no accounts found" while accounts exist', async ({ page }) => {
  await asAdmin(page);
  await page.goto('/settings/users?page=999');
  await expect(page.getByRole('heading', { name: /Benutzer/ }).first()).toBeVisible();
  await expect(page.getByText('Keine Konten gefunden.')).toBeHidden({ timeout: 5000 });
});

// Fixed with the review 03 fix round (F-14). The dates are counted from today, not written out: the
// second row must still be in the future when the test runs.
test('an assignment that ends shows its last day, not the day after', async ({ page }) => {
  const change = dayFromToday(60);
  const shown = (day: string) => day.split('-').reverse().join('.');
  const { hotel } = fixtures();
  const tag = Date.now().toString(36).slice(-5).toUpperCase();
  const [department] = await rows<{ id: string }>(
    `INSERT INTO departments (id, code, name) VALUES (gen_random_uuid(), $1, $2) RETURNING id`,
    [`RV${tag}`.replace(/[^A-Z0-9]/g, 'X'), `Abteilung ${tag}`],
  );
  const [unitDepartment] = await rows<{ id: string }>(
    `INSERT INTO unit_departments (id, unit_id, department_id) VALUES (gen_random_uuid(), $1, $2) RETURNING id`,
    [hotel, department?.id],
  );
  const [employee] = await rows<{ id: string }>(
    `INSERT INTO employees (id, employee_number, first_name, last_name, email, phone, entry_date)
     VALUES (gen_random_uuid(), $1, 'Greta', 'Bisdatum', $2, '+49 331 555 1', '2025-01-01') RETURNING id`,
    [`R3-${tag}`, `greta-${tag.toLowerCase()}@example.test`],
  );
  // The function is a value of the central list (rule E-10): the two this person has, made if missing.
  const functionValue = async (label: string) => {
    const [found] = await rows<{ id: string }>(
      `SELECT id FROM master_values WHERE list_key = 'employee-function' AND unit_id IS NULL AND lower(btrim(label)) = lower($1)`,
      [label],
    );
    if (found) return found.id;
    const [made] = await rows<{ id: string }>(
      `INSERT INTO master_values (id, list_key, code, label, is_local) VALUES (gen_random_uuid(), 'employee-function', $1, $2, false) RETURNING id`,
      [`e2e-${label.toLowerCase()}-${tag.toLowerCase()}`, label],
    );
    return made?.id;
  };
  await rows(
    `INSERT INTO employee_units (id, unit_id, employee_id, effective_from, effective_to, is_home, unit_department_id, function_value_id)
     VALUES (gen_random_uuid(), $1, $2, '2025-01-01', $4::date, true, $3, $5),
            (gen_random_uuid(), $1, $2, $4::date, NULL, true, $3, $6)`,
    [hotel, employee?.id, unitDepartment?.id, change, await functionValue('Rezeption'), await functionValue('Schichtleitung')],
  );
  await asAdmin(page);
  await page.goto(`/admin/employees/${employee?.id}`);
  await expect(page.getByRole('heading', { name: 'Greta Bisdatum' })).toBeVisible();
  // The new function counts from the day of the change, so the last day of the old one is the day before.
  await expect(page.getByText(`ab ${shown(change)}`)).toBeVisible();
  await expect(page.getByText(`bis ${shown(dayFromToday(59))}`)).toBeVisible({ timeout: 5000 });
});

// Fixed with the review 03 fix round (F-16): a save sends the version the form's values were read from.
test("after a conflict whose reload fails, Save again does not overwrite the other person's change", async ({ page }) => {
  // A person of this test's own: the flows of other files look for the shared people by name.
  const tag = Date.now().toString(36);
  const [person] = await rows<{ id: string }>(
    `INSERT INTO users (id, kind, email, first_name, last_name, display_name, status)
     VALUES (gen_random_uuid(), 'INTERNAL', $1, 'Nora', 'Winter', 'Nora Winter', 'ACTIVE') RETURNING id`,
    [`nora-${tag}@example.test`],
  );
  const id = person?.id as string;
  await asAdmin(page);
  await page.goto(`/settings/users/${id}/rights`);
  await page.getByRole('button', { name: 'Konto bearbeiten' }).click();
  await expect(page.locator('#account-first')).toHaveValue('Nora');

  // Someone else changes the first name in the meantime (the same admin from another window).
  const origin = new URL(page.url()).origin;
  const url = `${origin}/api/v1/admin/users/${id}`;
  const before = (await (await page.request.get(url)).json()) as { data: { version: number; lastName: string; email: string } };
  const other = await page.request.patch(url, {
    headers: { origin },
    data: { version: before.data.version, firstName: 'Nora-Marie', lastName: before.data.lastName, email: before.data.email },
  });
  expect(other.status()).toBe(200);

  // The reload after the conflict fails once (a network hiccup).
  await page.route(`**/api/v1/admin/users/${id}`, (route) =>
    route.request().method() === 'GET' ? route.fulfill({ status: 500, body: '{}' }) : route.continue(),
  );
  await page.locator('#account-last').fill('Winter-Neu');
  const first = page.waitForResponse((r) => r.url() === url && r.request().method() === 'PATCH');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  expect((await first).status()).toBe(409);
  await expect(page.locator('dialog[open]').getByText('Jemand anderes hat das inzwischen geändert')).toBeVisible();
  // The page behind the form has refreshed by now; the person presses Save again.
  await page.waitForTimeout(1500);
  const second = page.waitForResponse((r) => r.url() === url && r.request().method() === 'PATCH');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await second;
  await page.unroute(`**/api/v1/admin/users/${id}`);
  const after = (await (await page.request.get(url)).json()) as { data: { firstName: string } };
  expect(after.data.firstName).toBe('Nora-Marie');
});
