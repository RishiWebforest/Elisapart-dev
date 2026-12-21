// Build step 6, part 3 in a real browser (docs/plans/time-clock-part3.md, "Tests", browser; T-18 to T-24, T-34 to T-40).
// Laura asks to correct yesterday's work end and adds a photo (EMP-06, EMP-07); the hotel director decides it on ADM-09
// (ADM-10: cause "Mitarbeiter", the MAX line); Laura sees it approved and the corrected day (EMP-05). At the reception
// phone Laura ends work with her pause still open: the portal opens "Pausenende nachtragen", she fills it in, and the
// head of her department decides it on DH-04, where his own request is listed but not decidable. The director ends a
// session left open from the live board (ADM-07) and downloads the month as CSV (ADM-08).
// The setup is made through the routes the screens use: yesterday's days are entered by the management (ADM-08's day
// sheet route), the PINs and the phone as in part 2's flow.
import { expect, test, type Browser, type BrowserContext, type Cookie, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { v7 } from 'uuid';
import { dayFromToday, fixtures, shot, signIn, systemQuery, systemRows } from './helpers';

config({ path: resolve(import.meta.dirname, '../../../.env.test'), quiet: true });

const DESKTOP = { viewport: { width: 1440, height: 1024 }, isMobile: false, hasTouch: false, locale: 'de-DE' } as const;
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(2048)]);

interface Person {
  id: string;
  employee_id: string;
}

const before = new Map<string, { stage: string; since: string } | null>();
let desk: BrowserContext;
let origin: { origin: string };
let phoneCookie: Cookie;
let headId = '';
let people: Record<'laura' | 'uwe' | 'hanna', Person>;
const pins: Record<'laura' | 'uwe', string> = { laura: '', uwe: '' };
const yesterday = dayFromToday(-1);
/** Uwe's own request about yesterday's start (DH-04 lists it, never decidable there). */
let uweNumber = '';

const BERLIN_HM = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const minutesOf = (at: Date) => {
  const [h, m] = BERLIN_HM.format(at).split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
/** A Berlin wall time of a day as an instant. */
const berlin = (day: string, hm: string) => {
  const guess = new Date(`${day}T${hm}:00Z`);
  const wanted = Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
  return new Date(guess.getTime() - (minutesOf(guess) - wanted) * 60_000).toISOString();
};
/** Between 23:00 and 00:30 Berlin time, or on the last Sunday of March or October (the clock changes at night). */
const nearMidnightOrClockChange = () => {
  const now = minutesOf(new Date());
  if (now >= 23 * 60 || now < 30) return true;
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date()).split('-').map(Number);
  if (m !== 3 && m !== 10) return false;
  const last = new Date(Date.UTC(y ?? 0, m ?? 0, 0));
  return d === last.getUTCDate() - last.getUTCDay();
};

/**
 * The roster and the time module, switched on in the hotel for these flows only and put back after. Live since
 * 1 Jan 2026, so yesterday counts for MAX (T-36: Live on the work day).
 */
async function switchOn(module: 'roster' | 'time', hotel: string, adminId: string) {
  const rows = await systemRows<{ stage: string; since: string }>(
    `SELECT stage::text, stage_since::text AS since FROM unit_modules WHERE unit_id = $1 AND module = $2`,
    [hotel, module],
  );
  if (rows[0]) {
    before.set(module, rows[0]);
    await systemQuery(`UPDATE unit_modules SET stage = 'PRODUCTION', stage_since = '2026-01-01' WHERE unit_id = $1 AND module = $2`, [
      hotel,
      module,
    ]);
    return;
  }
  before.set(module, null);
  await systemQuery(
    `WITH go AS (
       INSERT INTO go_live_records (id, unit_id, module, approved_by_id, effective_date, release_version)
       VALUES (gen_random_uuid(), $1, $2, $3, '2026-01-01', 'e2e') RETURNING id)
     INSERT INTO unit_modules (id, unit_id, module, stage, stage_since, current_go_live_id)
     SELECT gen_random_uuid(), $1, $2, 'PRODUCTION', '2026-01-01', go.id FROM go`,
    [hotel, module, adminId],
  );
}

async function switchBack(module: 'roster' | 'time', hotel: string) {
  if (!before.has(module)) return;
  const was = before.get(module);
  if (was) {
    await systemQuery(
      `UPDATE unit_modules SET stage = $3::module_stage, stage_since = $4::timestamptz WHERE unit_id = $1 AND module = $2`,
      [hotel, module, was.stage, was.since],
    );
    return;
  }
  await systemQuery(`DELETE FROM unit_modules WHERE unit_id = $1 AND module = $2`, [hotel, module]);
  await systemQuery(`DELETE FROM go_live_records WHERE unit_id = $1 AND module = $2 AND release_version = 'e2e'`, [hotel, module]);
}

async function signedIn(browser: Browser, email: string, options: Parameters<Browser['newContext']>[0] = {}): Promise<Page> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await signIn(page, email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  return page;
}

async function typePin(page: Page, digits: string) {
  await page.keyboard.type(digits);
  await page.getByRole('button', { name: 'OK', exact: true }).click();
}

/** At the reception phone: the PIN, one button, back to the pad. */
async function press(page: Page, pin: string, button: string) {
  await typePin(page, pin);
  await page.getByRole('button', { name: button, exact: true }).click();
  await expect(page.getByText(/\d{2}:\d{2} erfasst/)).toBeVisible();
  await page.getByRole('button', { name: 'Zurück zur PIN-Eingabe' }).click();
}

const numberOf = async (where: string, params: unknown[]) =>
  (await systemRows<{ number: string; id: string }>(`SELECT number, id FROM correction_requests WHERE ${where}`, params))[0];

async function askAsUwe(browser: Browser, uweDay: string) {
  const { hotel, step3 } = fixtures();
  const uwe = await signedIn(browser, step3.uwe);
  const asked = await uwe.request.put(`/api/v1/time/corrections/${v7()}`, {
    headers: origin,
    data: {
      unitId: hotel,
      workDate: yesterday,
      recordKey: uweDay,
      target: 'WORK_START',
      requestedValue: { at: berlin(yesterday, '07:45') },
      reason: 'Früher angefangen: Aufbau Frühstück',
    },
  });
  expect(asked.ok(), await asked.text()).toBe(true);
  await uwe.context().close();
}

test.beforeAll(async ({ browser }) => {
  // "Today" and "yesterday" must not move during the flow, and an end typed as HH:MM must be a moment of today.
  test.skip(nearMidnightOrClockChange(), 'Berlin time is near midnight or today the clock changes');
  test.setTimeout(90_000);
  const { admin, hotel, step3 } = fixtures();
  await switchOn('roster', hotel, admin.id);
  await switchOn('time', hotel, admin.id);
  const personOf = async (email: string) => {
    const [row] = await systemRows<Person>(`SELECT id, employee_id FROM users WHERE email = $1`, [email]);
    if (!row?.employee_id) throw new Error(`no employee record for ${email}`);
    return row;
  };
  people = { laura: await personOf(step3.laura), uwe: await personOf(step3.uwe), hanna: await personOf(step3.hanna) };
  const [reception] = await systemRows<{ id: string }>(
    `SELECT ud.id FROM unit_departments ud JOIN departments d ON d.id = ud.department_id WHERE ud.unit_id = $1 AND d.code = 'E3'`,
    [hotel],
  );

  desk = await browser.newContext(DESKTOP);
  const page = await desk.newPage();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  origin = { origin: new URL(page.url()).origin };

  for (const who of ['laura', 'uwe'] as const) {
    const given = await page.request.post(`/api/v1/admin/employees/${people[who].employee_id}/kiosk-pin`, { headers: origin });
    expect(given.status()).toBe(201);
    pins[who] = (await given.json()).data.pin;
  }

  // Yesterday, entered by the management for Laura and Uwe (T-24: a missing day under a new key).
  const day = async (person: Person) => {
    const [made] = await systemRows<{ record_key: string }>(
      `SELECT record_key FROM time_record_current WHERE employee_id = $1 AND work_date = $2::date`,
      [person.employee_id, yesterday],
    );
    if (made) return made.record_key;
    const key = v7();
    const entered = await page.request.put(`/api/v1/admin/time/records/${key}`, {
      headers: origin,
      data: {
        unitId: hotel,
        employeeId: person.employee_id,
        workDate: yesterday,
        changes: {
          startAt: berlin(yesterday, '08:00'),
          endAt: berlin(yesterday, '16:00'),
          pauses: [{ startAt: berlin(yesterday, '12:00'), endAt: berlin(yesterday, '12:30') }],
        },
        cause: 'ADMIN',
        reason: 'Nachgetragen von der Hotelleitung',
      },
    });
    expect(entered.ok(), await entered.text()).toBe(true);
    return key;
  };
  await day(people.laura);
  const uweDay = await day(people.uwe);

  // Uwe heads the reception from today and decides its corrections (the right with DEPARTMENT, given by hand). A head an
  // earlier flow left there is ended first, as in part 2's flow.
  const today = dayFromToday(0);
  const heads = await systemRows<{ id: string; version: number; from: string }>(
    `SELECT id, version, to_char(effective_from, 'YYYY-MM-DD') AS from FROM department_heads
      WHERE unit_department_id = $1 AND (effective_to IS NULL OR effective_to > $2::date) AND effective_to IS DISTINCT FROM effective_from`,
    [reception?.id, today],
  );
  for (const earlier of heads) {
    const ended = await page.request.post(`/api/v1/admin/department-heads/${earlier.id}/end`, {
      headers: origin,
      data: { version: earlier.version, effectiveTo: earlier.from > today ? earlier.from : today },
    });
    expect(ended.status(), await ended.text()).toBe(200);
  }
  headId = v7();
  const head = await page.request.put(`/api/v1/admin/department-heads/${headId}`, {
    headers: origin,
    data: { unitDepartmentId: reception?.id, employeeId: people.uwe.employee_id, effectiveFrom: today },
  });
  expect(head.status(), await head.text()).toBe(200);
  const right = await page.request.put(`/api/v1/admin/users/${people.uwe.id}/overrides/${v7()}`, {
    headers: origin,
    data: { permissionKey: 'time.correction_decide', effect: 'GRANT', recordScope: 'DEPARTMENT', scopeType: 'UNIT', scopeUnitId: hotel },
  });
  // 409: the right is there from an earlier run of this setup (after a failed test the setup runs again).
  expect([201, 409], await right.text()).toContain(right.status());

  // Uwe's own request: he started earlier yesterday.
  uweNumber = (await numberOf(`employee_id = $1 AND state = 'PENDING'`, [people.uwe.employee_id]))?.number ?? '';
  if (!uweNumber) await askAsUwe(browser, uweDay);
  uweNumber = (await numberOf(`employee_id = $1 AND state = 'PENDING'`, [people.uwe.employee_id]))?.number ?? '';

  // The reception phone, registered as in part 2's flow.
  const phone = await browser.newContext();
  const phonePage = await phone.newPage();
  await signIn(phonePage, admin.email);
  await expect(phonePage.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const registered = await phonePage.request.post(`/api/v1/kiosk/devices/${v7()}`, {
    headers: origin,
    data: { unitId: hotel, name: `Rezeption ${Date.now().toString(36).slice(-4)}`, idleReturnSeconds: 60, displayLocale: 'de' },
  });
  expect(registered.status(), await registered.text()).toBe(201);
  const key = (await phone.cookies()).find((cookie) => cookie.name.endsWith('ep_kiosk'));
  if (!key) throw new Error('the phone got no key');
  phoneCookie = key;
  await phone.close();
});

test.afterAll(async () => {
  const { hotel } = fixtures();
  if (desk && headId)
    await desk.request.post(`/api/v1/admin/department-heads/${headId}/end`, {
      headers: origin,
      data: { version: 1, effectiveTo: dayFromToday(0) },
    });
  await desk?.close();
  await switchBack('time', hotel);
  await switchBack('roster', hotel);
});

test('Laura asks to correct her work end with a photo; the director approves it on ADM-09', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { step3 } = fixtures();

  // EMP-06: yesterday's work end, 16:30 instead of 16:00.
  await signIn(page, step3.laura);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto(`/time/corrections/new?date=${yesterday}`);
  await expect(page.getByRole('heading', { name: 'Korrektur beantragen', exact: true })).toBeVisible();
  await page.locator('select[name="entry"]').selectOption({ label: 'Dienstende 16:00' });
  await page.getByLabel('Beantragt', { exact: true }).fill('16:30');
  await page.locator('textarea[name="reason"]').fill('Nach Schichtende noch die Kasse gezählt.');
  await shot(page, 'emp06');
  await page.getByRole('button', { name: 'Antrag stellen', exact: true }).click();

  // EMP-07: sent; a photo of the cash count added.
  await expect(page.getByText('Antrag gestellt.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Dateien hinzufügen' }).click();
  const dialog = page.locator('[data-upload-dialog]');
  await dialog.locator('[data-file-input]').setInputFiles([{ name: 'kassenzettel.jpg', mimeType: 'image/jpeg', buffer: jpeg() }]);
  await page.getByRole('button', { name: 'Hochladen (1 Datei)' }).click();
  await expect(dialog.locator('[data-upload-item="done"]')).toContainText('kassenzettel.jpg');
  await page.getByRole('button', { name: 'Schließen', exact: true }).last().click();
  await expect(page.locator('[data-files-block] [data-file="ready"]').filter({ hasText: 'kassenzettel.jpg' })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText('Offen', { exact: true }).first()).toBeVisible();
  await shot(page, 'emp07');
  const asked = await numberOf(`employee_id = $1 AND state = 'PENDING' AND target = 'WORK_END'`, [people.laura.employee_id]);
  if (!asked) throw new Error('no request');

  // ADM-09 and ADM-10: the director picks the cause (nothing preset, D-4) and sees the MAX line before saving.
  const director = await signedIn(browser, step3.hanna, DESKTOP);
  await director.goto('/admin/time/corrections');
  await expect(director.getByRole('heading', { name: 'Korrekturen', exact: true })).toBeVisible();
  await director.locator(`[data-correction-row="${asked.number}"] button`).first().click();
  const sheet = director.locator(`[data-decision-sheet="${asked.number}"]`);
  await expect(sheet).toContainText('Nach Schichtende noch die Kasse gezählt.');
  await expect(sheet).toContainText('kassenzettel.jpg');
  await expect(sheet.locator('select')).toHaveValue('');
  await sheet.locator('select').selectOption({ label: 'Mitarbeiter' });
  await expect(sheet).toContainText(/Zählt für MAX: 1\. mitarbeiterverursachte Korrektur/);
  await shot(director, 'adm10');
  await director.getByRole('button', { name: 'Genehmigen', exact: true }).last().click();
  await expect(director.getByText(`${asked.number} genehmigt.`, { exact: false })).toBeVisible();
  await director.context().close();

  // EMP-07 and EMP-05: approved, and the day ends at 16:30.
  await page.reload();
  await expect(page.locator('[data-decision="APPROVED"]')).toBeVisible();
  await page.goto(`/time/records?month=${yesterday.slice(0, 7)}`);
  await expect(page.locator(`[data-day="${yesterday}"]`)).toContainText('16:30');
  await shot(page, 'emp05');
  const [record] = await systemRows<{ end_source: string }>(
    `SELECT end_source::text FROM time_record_current WHERE employee_id = $1 AND work_date = $2::date`,
    [people.laura.employee_id, yesterday],
  );
  expect(record?.end_source).toBe('CORRECTION');
});

test('a forgotten pause: Laura fills in its end, the head of her department decides it on DH-04', async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { step3 } = fixtures();

  // KIO-02: Uwe starts (the director ends his session later); Laura starts and pauses, and a minute later ends work
  // with the pause still open (T-11), so a pause end typed as HH:MM falls inside the session.
  await page.context().addCookies([phoneCookie]);
  await page.goto('/kiosk');
  await expect(page.getByText('Bitte 4-stellige PIN eingeben')).toBeVisible({ timeout: 15_000 });
  await press(page, pins.uwe, 'Dienst beginnen');
  await press(page, pins.laura, 'Dienst beginnen');
  await press(page, pins.laura, 'Pause beginnen');
  await page.waitForTimeout(61_000 - (Date.now() % 60_000));
  await press(page, pins.laura, 'Dienst beenden');
  const auto = await numberOf(`employee_id = $1 AND origin = 'SYSTEM_FORGOTTEN_PAUSE' AND state = 'PENDING'`, [people.laura.employee_id]);
  if (!auto) throw new Error('no automatic correction');
  const [ended] = await systemRows<{ end_at: Date }>(
    `SELECT end_at FROM time_record_current WHERE employee_id = $1 AND end_at IS NOT NULL ORDER BY end_at DESC LIMIT 1`,
    [people.laura.employee_id],
  );
  const pauseEnd = BERLIN_HM.format(new Date(ended?.end_at ?? 0));

  // EMP-05 shows the day "to complete"; EMP-07 "Pausenende nachtragen" (T-35).
  const own = await signedIn(browser, step3.laura);
  await own.goto('/time/records');
  await own
    .locator(`[data-day="${dayFromToday(0)}"]`)
    .getByText('Bitte nachtragen')
    .first()
    .click();
  await expect(own.getByText('Pausenende nachtragen')).toBeVisible();
  await own.getByLabel('Beantragt', { exact: true }).fill(pauseEnd);
  await own.locator('textarea[name="reason"]').fill('Pause zu Ende, an der Rezeption vergessen.');
  await own.getByRole('button', { name: 'Nachtragen', exact: true }).click();
  await expect(own.getByText('Pausenende nachtragen')).toHaveCount(0);
  await shot(own, 'emp07-completed');
  await own.context().close();

  // DH-04: Uwe decides Laura's, and his own request is listed without a decision.
  const head = await signedIn(browser, step3.uwe, DESKTOP);
  await head.goto('/department/corrections');
  await expect(head.getByRole('heading', { name: 'Korrekturen der Abteilung' })).toBeVisible();
  // On a desktop the queue is a table; its row names the correction by its number.
  const rowOf = (number: string) => head.locator('tr').filter({ has: head.locator(`[data-correction-row="${number}"]`) });
  const mine = rowOf(uweNumber);
  await expect(mine).toContainText('Eigener Antrag: Hotelleitung');
  await shot(head, 'dh04');
  await head.locator(`[data-correction-row="${auto.number}"] button`).click();
  const sheet = head.locator(`[data-decision-sheet="${auto.number}"]`);
  await expect(sheet).toContainText('Pause zu Ende, an der Rezeption vergessen.');
  await sheet.locator('select').selectOption({ label: 'Technisch' });
  await expect(sheet).toContainText('keine MAX-Wirkung');
  await head.getByRole('button', { name: 'Genehmigen', exact: true }).last().click();
  await expect(head.getByText(`${auto.number} genehmigt.`, { exact: false })).toBeVisible();
  // His own request opens its page, where he may not decide it.
  await head.goto('/department/corrections');
  await head.locator(`[data-correction-row="${uweNumber}"] button`).click();
  await expect(head).toHaveURL(/\/time\/corrections\//);
  await expect(head.getByRole('button', { name: 'Entscheiden', exact: true })).toHaveCount(0);
  await head.context().close();

  const [decided] = await systemRows<{ state: string; decider_capacity: string; cause: string }>(
    `SELECT state::text, decider_capacity::text, cause::text FROM correction_requests WHERE id = $1`,
    [auto.id],
  );
  expect(decided).toEqual({ state: 'APPROVED', decider_capacity: 'DEPARTMENT_HEAD', cause: 'TECHNICAL' });
});

test('the director ends a session left open on ADM-07 and downloads the month on ADM-08', async ({ browser }) => {
  test.setTimeout(90_000);
  const { step3 } = fixtures();
  const director = await signedIn(browser, step3.hanna, DESKTOP);
  await director.goto('/admin/time/live');
  await expect(director.getByRole('heading', { name: 'Status im Haus', exact: true })).toBeVisible();
  await director.locator('[data-board-row="Uwe Benutzer"]').getByRole('button', { name: 'Uwe Benutzer' }).click();
  await director.getByRole('button', { name: 'Dienst beenden (Zeitkorrektur)' }).click();
  const sheet = director.locator('[data-end-session="Uwe Benutzer"]');
  await sheet.getByLabel('Dienstende', { exact: true }).fill(BERLIN_HM.format(new Date()));
  await sheet.locator('select').selectOption({ label: 'Mitarbeiter' });
  await sheet.locator('textarea').fill('Ausstempeln vergessen, telefonisch bestätigt.');
  await shot(director, 'adm07-end-session');
  await director.getByRole('button', { name: 'Dienst beenden', exact: true }).click();
  await expect(director.getByText('Dienst von Uwe Benutzer beendet.')).toBeVisible();
  await expect(director.locator('[data-board-row="Uwe Benutzer"]')).toHaveCount(0);
  const [record] = await systemRows<{ end_source: string }>(
    `SELECT end_source::text FROM time_record_current WHERE employee_id = $1 AND work_date = $2::date ORDER BY start_at DESC LIMIT 1`,
    [people.uwe.employee_id, dayFromToday(0)],
  );
  expect(record?.end_source).toBe('ADMIN');

  // ADM-08: the month's CSV, the same rows as the board.
  await director.goto('/admin/time/records');
  const [download] = await Promise.all([director.waitForEvent('download'), director.getByRole('link', { name: 'Export (CSV)' }).click()]);
  const csv = await readFile((await download.path()) ?? '', 'utf8');
  expect(csv).toContain('Laura Akte');
  expect(csv).toContain('Uwe Benutzer');
  await director.context().close();
});
