// Build step 6, part 1 in a real browser (docs/plans/time-clock.md, T-1 to T-11): at the desk the admin gives Laura a
// clock-in PIN on ADM-18 (shown once); on the phone the admin signs in, registers it as the hotel's reception phone
// (KIO-03) and leaves; Laura types a wrong PIN, then hers, and starts work, pauses, ends the pause and ends work
// (KIO-01, KIO-02); the record holds it. The admin revokes the phone on ADM-18 and the phone says it is not registered.
import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { fixtures, PASSWORD, shot, systemQuery, systemRows } from './helpers';

config({ path: resolve(import.meta.dirname, '../../../.env.test'), quiet: true });

// The time module is switched on in the hotel for these flows only, and put back after (as the roster flows do).
let switchedOn = false;
let stageBefore: string | null = null;
test.beforeAll(async () => {
  const { admin, hotel } = fixtures();
  const before = await systemRows<{ stage: string }>(`SELECT stage::text FROM unit_modules WHERE unit_id = $1 AND module = 'time'`, [
    hotel,
  ]);
  if (before[0]) {
    stageBefore = before[0].stage;
    await systemQuery(`UPDATE unit_modules SET stage = 'PRODUCTION' WHERE unit_id = $1 AND module = 'time'`, [hotel]);
    return;
  }
  switchedOn = true;
  await systemQuery(
    `WITH go AS (
       INSERT INTO go_live_records (id, unit_id, module, approved_by_id, effective_date, release_version)
       VALUES (gen_random_uuid(), $1, 'time', $2, '2026-01-01', 'e2e') RETURNING id)
     INSERT INTO unit_modules (id, unit_id, module, stage, current_go_live_id)
     SELECT gen_random_uuid(), $1, 'time', 'PRODUCTION', go.id FROM go`,
    [hotel, admin.id],
  );
});
test.afterAll(async () => {
  const { hotel } = fixtures();
  if (stageBefore) {
    await systemQuery(`UPDATE unit_modules SET stage = $2::module_stage WHERE unit_id = $1 AND module = 'time'`, [hotel, stageBefore]);
    return;
  }
  if (!switchedOn) return;
  await systemQuery(`DELETE FROM unit_modules WHERE unit_id = $1 AND module = 'time'`, [hotel]);
  await systemQuery(`DELETE FROM go_live_records WHERE unit_id = $1 AND module = 'time' AND release_version = 'e2e'`, [hotel]);
});

/** The admin at the desk, in the hotel of the flows, on ADM-18. */
async function timeSettings(page: Page) {
  const { admin, hotel } = fixtures();
  await page.goto('/login');
  await page.locator('#email').fill(admin.email);
  await page.locator('#password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const switcher = page.getByLabel('Hotel wechseln');
  if (await switcher.count()) {
    const switched = page.waitForResponse((r) => r.url().includes('/session/active-unit') && r.ok());
    await switcher.selectOption(hotel);
    await switched;
  }
  await page.getByRole('link', { name: 'Zeit & Abwesenheiten', exact: true }).first().click();
  // Part 2: the entry opens its first tab, the live board; the settings are the tab "Einstellungen".
  await expect(page.getByRole('heading', { name: 'Status im Haus', exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: 'Zeit & Abwesenheiten' }).getByRole('link', { name: 'Einstellungen', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Zeit-Einstellungen', exact: true })).toBeVisible();
}

/** Types digits on the phone's keyboard and confirms, as a keyboard at reception would. */
async function typePin(page: Page, digits: string) {
  await page.keyboard.type(digits);
  await page.getByRole('button', { name: 'OK', exact: true }).click();
}

/** Presses one of KIO-02's buttons; the answer names the time it was recorded. */
async function press(page: Page, button: string, recorded: RegExp) {
  await page.getByRole('button', { name: button, exact: true }).click();
  await expect(page.getByText(recorded)).toBeVisible();
}

test('reception phone: a PIN given, the phone registered, work started, paused and ended, the phone revoked', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const { admin } = fixtures();
  const tag = Date.now().toString(36).slice(-4);
  const phoneName = `Rezeption ${tag}`;

  // ADM-18 at the desk: Laura gets a PIN, shown once.
  const desk = await browser.newContext({ viewport: { width: 1440, height: 1024 }, locale: 'de-DE' });
  const office = await desk.newPage();
  await timeSettings(office);
  const laura = office.locator('[data-pin-person]').filter({ hasText: 'Laura Akte' });
  await expect(laura).toContainText('noch keine PIN');
  await laura.getByRole('button', { name: 'PIN vergeben', exact: true }).click();
  // Every row holds its own (closed) PIN dialog; Laura's is the one that opened.
  const shown = laura.locator('[data-new-pin]');
  await expect(shown).toHaveText(/^\d{4}$/);
  const pin = ((await shown.textContent()) ?? '').trim();
  await shot(office, 'adm18-pin-shown');
  await office.getByRole('button', { name: 'Fertig', exact: true }).click();
  await expect(laura).toContainText('PIN gesetzt');
  await expect(laura.getByRole('button', { name: 'PIN neu vergeben', exact: true })).toBeVisible();

  // KIO-03 on the phone: not registered, the admin signs in there and sets it up.
  await page.goto('/kiosk');
  await expect(page.getByRole('heading', { name: 'Gerät nicht registriert' })).toBeVisible();
  await shot(page, 'kio03-unregistered');
  await page.getByRole('link', { name: 'Als Hotelleitung anmelden' }).click();
  await page.locator('#email').fill(admin.email);
  await page.locator('#password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Empfangstelefon einrichten' })).toBeVisible();
  await page.getByLabel('Gerätename').fill(phoneName);
  await page.getByLabel('Rückkehr zur PIN-Eingabe nach').selectOption('30');
  await page.getByLabel('Sprache auf dem Gerät').selectOption('de');
  await shot(page, 'kio03-setup');
  await page.getByRole('button', { name: 'Als Empfangstelefon einrichten' }).click();
  await expect(page.getByText('Aktiv', { exact: true })).toBeVisible();
  await shot(page, 'kio03-registered');
  // The admin's session on the phone has ended: the phone holds only its own key.
  const cookies = (await page.context().cookies()).map((c) => c.name);
  expect(cookies).toContain('ep_kiosk');
  expect(cookies.filter((name) => /session/i.test(name))).toEqual([]);
  // The pad opens by itself after 3 seconds ("Jetzt starten" opens it at once).
  await expect(page.getByText('Bitte 4-stellige PIN eingeben')).toBeVisible({ timeout: 15_000 });
  await shot(page, 'kio01');

  // KIO-01: a wrong PIN, then Laura's.
  const wrong = await (await import('@elisapart/core/testing')).unusedPin();
  await typePin(page, wrong);
  await expect(page.getByText('PIN nicht erkannt. Bitte erneut eingeben.')).toBeVisible();
  await shot(page, 'kio01-wrong');
  await typePin(page, pin);
  await expect(page.getByText('Laura Akte')).toBeVisible();
  await expect(page.getByText('Nicht im Dienst')).toBeVisible();
  await expect(page.getByText('Keine Schicht im Dienstplan')).toBeVisible();
  await shot(page, 'kio02-off');

  // KIO-02: one press per PIN, as at reception. Each answer names the time it was recorded and greys the buttons; the
  // cross goes back to the pad, and the next PIN shows the new state with only the buttons that apply.
  await page.getByRole('button', { name: 'Dienst beginnen' }).click();
  await expect(page.getByText(/^Dienstbeginn \d{2}:\d{2} erfasst$/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pause beginnen' })).toBeDisabled();
  await shot(page, 'kio02-started');
  await page.getByRole('button', { name: 'Zurück zur PIN-Eingabe' }).click();
  await typePin(page, pin);
  await expect(page.getByText('Im Dienst', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Dienst beginnen' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Pause beenden' })).toBeDisabled();
  await shot(page, 'kio02-in-service');
  await press(page, 'Pause beginnen', /^Pause ab \d{2}:\d{2} erfasst$/);
  await page.getByRole('button', { name: 'Zurück zur PIN-Eingabe' }).click();
  await typePin(page, pin);
  await expect(page.getByText('Pause', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pause beginnen' })).toBeDisabled();
  await shot(page, 'kio02-pause');
  await press(page, 'Pause beenden', /^Pausenende \d{2}:\d{2} erfasst$/);
  await page.getByRole('button', { name: 'Zurück zur PIN-Eingabe' }).click();
  await typePin(page, pin);
  await press(page, 'Dienst beenden', /^Dienstende \d{2}:\d{2} erfasst$/);
  await expect(page.getByText('Nicht im Dienst')).toBeVisible();

  // The record: one session, ended, with one closed pause, no shift planned, started and ended at the reception phone.
  const [record] = await systemRows<{ ended: boolean; no_shift: boolean; pauses: number; open_pauses: number; source: string }>(
    `SELECT r.end_at IS NOT NULL AS ended, r.no_shift_planned AS no_shift, r.start_source::text AS source,
            (SELECT count(*)::int FROM time_record_pauses p WHERE p.time_record_id = r.id) AS pauses,
            (SELECT count(*)::int FROM time_record_pauses p WHERE p.time_record_id = r.id AND p.end_at IS NULL) AS open_pauses
       FROM time_record_current r JOIN employees e ON e.id = r.employee_id
      WHERE e.first_name = 'Laura' AND e.last_name = 'Akte'
      ORDER BY r.start_at DESC LIMIT 1`,
  );
  expect(record).toEqual({ ended: true, no_shift: true, pauses: 1, open_pauses: 0, source: 'KIOSK' });

  // ADM-18: the phone is listed; revoked there, it stops at once.
  await office.reload();
  const phone = office.locator('[data-device]').filter({ hasText: phoneName });
  await expect(phone).toContainText('zuletzt aktiv');
  await shot(office, 'adm18');
  await phone.getByRole('button', { name: 'Sperren', exact: true }).click();
  const dialog = office.getByRole('dialog', { name: 'Gerät sperren?' });
  await dialog.getByRole('button', { name: 'Sperren', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(phone).toContainText('Gesperrt');
  await expect(phone.getByRole('button', { name: 'Sperren', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Zurück zur PIN-Eingabe' }).click();
  await typePin(page, pin);
  await expect(page.getByRole('heading', { name: 'Gerät nicht registriert' })).toBeVisible();
  await desk.close();
});
