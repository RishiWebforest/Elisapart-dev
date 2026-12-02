// Build step 5 in a real browser. Part 1 (ADM-05, ADM-02, ADM-03): a hotel's own shift model with its times, then a
// draft shift from it in next week's grid, changed and removed; an employee gets no roster editor. Part 2 (ADM-04,
// EMP-02, EMP-03, ADM-06): a week published, a shift changed and published again, the employee confirms on the
// phone, and the confirmations page shows it.
import { expect, test } from '@playwright/test';
import { dayFromToday, fixtures, shot, signIn, systemQuery, systemRows } from './helpers';

// The roster is switched on in the hotel for these flows only: other flows switch the module in the same hotel.
let switchedOn = false;
let stageBefore: string | null = null;
test.beforeAll(async () => {
  const { admin, hotel } = fixtures();
  // Only when no other flow switched it on already (hotels.spec takes it live); then it is switched back after.
  const before = await systemRows<{ stage: string }>(`SELECT stage::text FROM unit_modules WHERE unit_id = $1 AND module = 'roster'`, [
    hotel,
  ]);
  if (before[0]) {
    stageBefore = before[0].stage;
    await systemQuery(`UPDATE unit_modules SET stage = 'PRODUCTION' WHERE unit_id = $1 AND module = 'roster'`, [hotel]);
    return;
  }
  switchedOn = true;
  await systemQuery(
    `WITH go AS (
       INSERT INTO go_live_records (id, unit_id, module, approved_by_id, effective_date, release_version)
       VALUES (gen_random_uuid(), $1, 'roster', $2, '2026-01-01', 'e2e') RETURNING id)
     INSERT INTO unit_modules (id, unit_id, module, stage, current_go_live_id)
     SELECT gen_random_uuid(), $1, 'roster', 'PRODUCTION', go.id FROM go`,
    [hotel, admin.id],
  );
});
test.afterAll(async () => {
  const { hotel } = fixtures();
  if (stageBefore) {
    await systemQuery(`UPDATE unit_modules SET stage = $2::module_stage WHERE unit_id = $1 AND module = 'roster'`, [hotel, stageBefore]);
    return;
  }
  if (!switchedOn) return;
  await systemQuery(`DELETE FROM unit_modules WHERE unit_id = $1 AND module = 'roster'`, [hotel]);
  await systemQuery(`DELETE FROM go_live_records WHERE unit_id = $1 AND module = 'roster' AND release_version = 'e2e'`, [hotel]);
});

test('shift models and the draft week: a model of the hotel, a shift made, changed and removed', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1024 });
  const { admin, hotel } = fixtures();
  const tag = Date.now().toString(36).slice(-4);
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const switcher = page.getByLabel('Hotel wechseln');
  if (await switcher.count()) {
    const switched = page.waitForResponse((r) => r.url().includes('/session/active-unit') && r.ok());
    await switcher.selectOption(hotel);
    await switched;
  }
  await page.getByRole('link', { name: 'Dienstplan', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Dienstplan', exact: true })).toBeVisible();

  // ADM-05: the starter models are central; the hotel adds its own, counting as "Spät".
  await page.getByRole('link', { name: 'Schichtmodelle', exact: true }).click();
  await expect(page.locator('[data-shift-model="Früh"]')).toBeVisible();
  await page.getByRole('button', { name: 'Neues Modell' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Name *').fill(`Spätdienst ${tag}`);
  await sheet.getByLabel('Zählt als *').selectOption({ label: 'Spät' });
  await sheet.getByLabel('Beginn *').fill('15:00');
  await sheet.getByLabel('Ende *').fill('23:00');
  await sheet.getByLabel('Ende *').blur();
  await sheet.getByTitle('Violett').click();
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  const model = page.locator(`[data-shift-model="Spätdienst ${tag}"]`);
  await expect(model).toContainText('15:00–23:00');
  await expect(model.getByText('Hotelspezifisch')).toBeVisible();
  await shot(page, 'adm05');

  // ADM-02: next week, a shift for Laura on Monday from the new model.
  await page.getByRole('link', { name: 'Dienstplan', exact: true }).last().click();
  await page.getByRole('link', { name: 'Nächste Woche' }).click();
  await expect(page).toHaveURL(/week=/);
  const laura = page.locator('[data-roster-person="Laura Akte"]');
  await laura.locator('[data-add-shift]').first().click();
  await expect(sheet.getByRole('heading', { name: 'Schicht anlegen' })).toBeVisible();
  await sheet.getByLabel('Modell').selectOption({ label: `Spätdienst ${tag} (15:00–23:00)` });
  await expect(sheet.getByLabel('Beginn *')).toHaveValue('15:00');
  await shot(page, 'adm03');
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  const chip = laura.locator('[data-shift="15:00-23:00"]');
  await expect(chip).toBeVisible();
  await expect(chip).toContainText(`Spätdienst ${tag}`);
  await expect(page.getByText('Entwurf', { exact: true })).toBeVisible();
  await shot(page, 'adm02');

  // Changed: a later end; then removed.
  await chip.click();
  await expect(sheet.getByRole('heading', { name: 'Schicht ändern' })).toBeVisible();
  await sheet.getByLabel('Ende *').fill('23:30');
  await sheet.getByLabel('Ende *').blur();
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  const changed = laura.locator('[data-shift="15:00-23:30"]');
  await expect(changed).toBeVisible();
  await changed.click();
  await sheet.getByRole('button', { name: 'Schicht löschen' }).click();
  await expect(laura.locator('[data-shift]')).toHaveCount(0);
});

test('an employee gets no roster editor', async ({ page }) => {
  const { employee } = fixtures();
  await signIn(page, employee.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Dienstplan', exact: true })).toHaveCount(0);
  const response = await page.goto('/admin/roster');
  expect(response?.status()).toBe(403);
});

test('publish, change, publish again; the employee confirms on the phone; the confirmations page shows it', async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 1024 });
  const { admin, hotel, step3 } = fixtures();
  // A Monday three weeks ahead: a week of its own for this flow.
  const day = new Date(`${dayFromToday(21)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  const monday = day.toISOString().slice(0, 10);
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const switcher = page.getByLabel('Hotel wechseln');
  if (await switcher.count()) {
    const switched = page.waitForResponse((r) => r.url().includes('/session/active-unit') && r.ok());
    await switcher.selectOption(hotel);
    await switched;
  }
  await page.goto(`/admin/roster?week=${monday}`);
  const laura = page.locator('[data-roster-person="Laura Akte"]');
  await laura.locator('[data-add-shift]').nth(2).click();
  const sheet = page.getByRole('dialog', { name: 'Schicht anlegen' });
  await sheet.getByLabel('Modell').selectOption({ label: 'Früh (06:30–14:30)' });
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(laura.locator('[data-shift="06:30-14:30"]')).toHaveAttribute('data-state', 'NEW');

  // ADM-04: the first publication.
  await page.locator('[data-open-publish]').click();
  const dialog = page.getByRole('dialog', { name: 'Dienstplan veröffentlichen' });
  await expect(dialog.getByText(/erste Veröffentlichung/)).toBeVisible();
  await dialog.locator('[data-publish]').click();
  await expect(page.getByText('Veröffentlicht: Version 1.')).toBeVisible();
  await expect(laura.locator('[data-shift="06:30-14:30"]')).toHaveAttribute('data-state', 'PUBLISHED');

  // A later end, published again: Laura has to confirm.
  await laura.locator('[data-shift="06:30-14:30"]').click();
  const change = page.getByRole('dialog', { name: 'Schicht ändern' });
  await expect(change.getByText('Veröffentlichte Schicht')).toBeVisible();
  await change.getByLabel('Ende *').fill('15:30');
  await change.getByLabel('Ende *').blur();
  await change.getByRole('button', { name: 'Speichern' }).click();
  await expect(laura.locator('[data-shift="06:30-15:30"]')).toHaveAttribute('data-state', 'CHANGED');
  await page.locator('[data-open-publish]').click();
  const again = page.getByRole('dialog', { name: 'Dienstplan erneut veröffentlichen' });
  await expect(again.getByText(/Laura Akte/)).toBeVisible();
  await expect(again.getByText(/Bestätigung nötig/)).toBeVisible();
  await shot(page, 'adm04');
  await again.getByRole('button', { name: 'Version 2 veröffentlichen' }).click();
  await expect(page.getByText('Veröffentlicht: Version 2.')).toBeVisible();
  await expect(page.getByText('1 Bestätigung offen')).toBeVisible();

  // EMP-02, EMP-03 on the phone: Home shows the change; Laura opens it and confirms.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'de-DE' });
  const employee = await phone.newPage();
  await signIn(employee, step3.laura);
  await expect(employee.locator('[data-shift-change-actions]')).toBeVisible();
  await employee.locator('[data-shift-change-actions] a').first().click();
  await expect(employee.locator('[data-confirm-box]')).toBeVisible();
  await shot(employee, 'emp03');
  await employee.locator('[data-confirm-box]').getByRole('button', { name: 'Bestätigen' }).click();
  await expect(employee.locator('[data-confirmed]')).toBeVisible();
  await employee.getByRole('link', { name: 'Zurück zum Dienstplan' }).last().click();
  await expect(
    employee.locator(`[data-my-shift^="${new Date(Date.parse(`${monday}T00:00:00Z`) + 2 * 86_400_000).toISOString().slice(0, 10)}"]`),
  ).toBeVisible();
  await shot(employee, 'emp02');
  await phone.close();

  // ADM-06: confirmed.
  await page.goto(`/admin/roster/acknowledgments?week=${monday}`);
  await expect(page.locator('[data-ack-row="Laura Akte"]').getByText(/Bestätigt/)).toBeVisible();
  await shot(page, 'adm06');
});
