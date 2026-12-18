// Build step 6, part 2 in a real browser (docs/plans/time-clock-part2.md, "Tests", browser; T-7, T-12 to T-15, T-29 to
// T-31, T-33). Laura starts work at the reception phone, pauses and ends the pause on her own phone (EMP-04) and sets
// "Außer Haus" with a note for the management only; a colleague sees her out of house without the note (EMP-08); the
// head of her department sees the note on the department overview (DH-01); the hotel director sees her on the live
// board (ADM-07), beside a colleague who has not clocked in, and ends her status there; at the reception phone she sets
// "Außer Haus" again (KIO-02) and ends work, which ends the status, and she drops off both lists. Then home office: a
// person with the right and a home-office shift starts and ends on their own phone, and the board shows it.
// The setup is made through the routes the screens use (part 1's flow gives the PIN and registers the phone on screen).
import { expect, test, type Browser, type BrowserContext, type Cookie, type Page } from '@playwright/test';
import { v7 } from 'uuid';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { dayFromToday, fixtures, shot, signIn, systemQuery, systemRows } from './helpers';

config({ path: resolve(import.meta.dirname, '../../../.env.test'), quiet: true });

const DESKTOP = { viewport: { width: 1440, height: 1024 }, isMobile: false, hasTouch: false, locale: 'de-DE' } as const;
const PHONE_CALL = 'tel:+493315553000'; // the number every person of the step 3 flows has on their record

interface Person {
  id: string;
  employee_id: string;
}

/** The roster and the time module are switched on in the hotel for these flows only, and put back after. */
const before = new Map<string, string | null>();
/** The admin's own browser at the desk: the setup's routes, and the clean-up after. */
let desk: BrowserContext;
let origin: { origin: string };
let pin = '';
let phoneCookie: Cookie;
let phoneName = '';
let headId = '';
let started: Date;
let people: Record<'laura' | 'nina' | 'paul' | 'uwe' | 'hanna', Person>;
/** Paul's shift began 20 minutes ago and he has not clocked in (not made in the first 25 minutes of the day). */
let paulStart: string | null = null;

/** Berlin's clock now, in minutes since midnight. */
const nowMinutes = () => {
  const [h, m] = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(new Date())
    .split(':')
    .map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
/** Between 23:15 and 00:30 Berlin time, or on the last Sunday of March or October (the clock changes at night). */
const nearMidnightOrClockChange = () => {
  const now = nowMinutes();
  if (now >= 23 * 60 + 15 || now < 30) return true;
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date()).split('-').map(Number);
  if (m !== 3 && m !== 10) return false;
  const last = new Date(Date.UTC(y ?? 0, m ?? 0, 0));
  const lastSunday = last.getUTCDate() - last.getUTCDay();
  return d === lastSunday;
};
const hhmm = (minutes: number) => {
  const day = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(day / 60)).padStart(2, '0')}:${String(day % 60).padStart(2, '0')}`;
};
/** A Monday's day for a day. */
const mondayOf = (day: string) => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
};

async function switchOn(module: 'roster' | 'time', hotel: string, adminId: string) {
  const rows = await systemRows<{ stage: string }>(`SELECT stage::text FROM unit_modules WHERE unit_id = $1 AND module = $2`, [
    hotel,
    module,
  ]);
  if (rows[0]) {
    before.set(module, rows[0].stage);
    await systemQuery(`UPDATE unit_modules SET stage = 'PRODUCTION' WHERE unit_id = $1 AND module = $2`, [hotel, module]);
    return;
  }
  before.set(module, null);
  await systemQuery(
    `WITH go AS (
       INSERT INTO go_live_records (id, unit_id, module, approved_by_id, effective_date, release_version)
       VALUES (gen_random_uuid(), $1, $2, $3, '2026-01-01', 'e2e') RETURNING id)
     INSERT INTO unit_modules (id, unit_id, module, stage, current_go_live_id)
     SELECT gen_random_uuid(), $1, $2, 'PRODUCTION', go.id FROM go`,
    [hotel, module, adminId],
  );
}

async function switchBack(module: 'roster' | 'time', hotel: string) {
  if (!before.has(module)) return;
  const stage = before.get(module);
  if (stage) {
    await systemQuery(`UPDATE unit_modules SET stage = $3::module_stage WHERE unit_id = $1 AND module = $2`, [hotel, module, stage]);
    return;
  }
  await systemQuery(`DELETE FROM unit_modules WHERE unit_id = $1 AND module = $2`, [hotel, module]);
  await systemQuery(`DELETE FROM go_live_records WHERE unit_id = $1 AND module = $2 AND release_version = 'e2e'`, [hotel, module]);
}

/** Signs in and waits for Home, so the next page opens with the session. */
async function signedIn(browser: Browser, email: string, options: Parameters<Browser['newContext']>[0] = {}): Promise<Page> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await signIn(page, email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  return page;
}

/** Types digits on the phone's keyboard and confirms, as a keyboard at reception would. */
async function typePin(page: Page, digits: string) {
  await page.keyboard.type(digits);
  await page.getByRole('button', { name: 'OK', exact: true }).click();
}

/** The row of the live board's table for a person. */
const boardRow = (page: Page, name: string) => page.locator('tr').filter({ has: page.locator(`[data-board-row="${name}"]`) });

test.beforeAll(async ({ browser }) => {
  // The board and DH-01 read "today" (review 10 F-24): the flow does not run across midnight or on a clock-change day.
  test.skip(nearMidnightOrClockChange(), 'Berlin time is near midnight or today the clock changes');
  test.setTimeout(90_000);
  const { admin, hotel, step3 } = fixtures();
  started = new Date();
  await switchOn('roster', hotel, admin.id);
  await switchOn('time', hotel, admin.id);

  const personOf = async (email: string) => {
    const [row] = await systemRows<Person>(`SELECT id, employee_id FROM users WHERE email = $1`, [email]);
    if (!row?.employee_id) throw new Error(`no employee record for ${email}`);
    return row;
  };
  people = {
    laura: await personOf(step3.laura),
    nina: await personOf(step3.nina),
    paul: await personOf(step3.paul),
    uwe: await personOf(step3.uwe),
    hanna: await personOf(step3.hanna),
  };
  const [reception] = await systemRows<{ id: string }>(
    `SELECT ud.id FROM unit_departments ud JOIN departments d ON d.id = ud.department_id WHERE ud.unit_id = $1 AND d.code = 'E3'`,
    [hotel],
  );

  desk = await browser.newContext(DESKTOP);
  const page = await desk.newPage();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  origin = { origin: new URL(page.url()).origin };

  // Laura's PIN (ADM-20's PIN card).
  const given = await page.request.post(`/api/v1/admin/employees/${people.laura.employee_id}/kiosk-pin`, { headers: origin });
  expect(given.status()).toBe(201);
  pin = (await given.json()).data.pin;

  // Nina may clock home office in the hotel (T-12: a right given per person).
  const right = await page.request.put(`/api/v1/admin/users/${people.nina.id}/overrides/${v7()}`, {
    headers: origin,
    data: { permissionKey: 'time.clock_home_office', effect: 'GRANT', recordScope: 'ALL', scopeType: 'UNIT', scopeUnitId: hotel },
  });
  expect(right.status()).toBe(201);

  // Today's published roster: Laura at reception and Nina in home office, both from just after now for four hours; Paul from 20
  // minutes ago, so the board warns that he has not clocked in.
  const today = dayFromToday(0);
  const now = nowMinutes();
  const shift = async (person: Person, start: number, homeOffice = false) => {
    const saved = await page.request.put(`/api/v1/admin/roster/shifts/${v7()}`, {
      headers: origin,
      data: {
        unitId: hotel,
        employeeId: person.employee_id,
        shiftDate: today,
        startTime: hhmm(start),
        endTime: hhmm(start + 240),
        endsNextDay: start + 240 >= 1440,
        unitDepartmentId: reception?.id,
        isHomeOffice: homeOffice,
      },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
  };
  // Laura's and Nina's shifts start 10 minutes ahead, so a clock-in is never late however long the set-up takes
  // (review 10 F-24); Paul's began 20 minutes ago.
  const from = now - (now % 5);
  await shift(people.laura, from + 10);
  await shift(people.nina, from + 10, true);
  if (from >= 25) {
    paulStart = hhmm(from - 20);
    await shift(people.paul, from - 20);
  }
  const weeks = await systemRows<{ id: string; version: number }>(
    `SELECT id, version FROM roster_weeks WHERE unit_id = $1 AND week_start = $2`,
    [hotel, mondayOf(today)],
  );
  const published = await page.request.post(`/api/v1/admin/roster/publications/${v7()}`, {
    headers: origin,
    data: { unitId: hotel, weeks: weeks.map((week) => ({ weekId: week.id, version: week.version })) },
  });
  expect(published.status(), await published.text()).toBe(200);

  // Uwe heads the reception from today (the Departments tab), for DH-01; withdrawn after the flows. A head an earlier
  // flow left there (step 3's sets Henrik Kopf) is ended first, from today or from its own first day.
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

  // The reception phone: the admin signs in on it and registers it (KIO-03), which ends the admin's session there.
  phoneName = `Rezeption ${Date.now().toString(36).slice(-4)}`;
  const phone = await browser.newContext();
  const phonePage = await phone.newPage();
  await signIn(phonePage, admin.email);
  await expect(phonePage.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const registered = await phonePage.request.post(`/api/v1/kiosk/devices/${v7()}`, {
    headers: origin,
    data: { unitId: hotel, name: phoneName, idleReturnSeconds: 60, displayLocale: 'de' },
  });
  expect(registered.status(), await registered.text()).toBe(201);
  const key = (await phone.cookies()).find((cookie) => cookie.name.endsWith('ep_kiosk'));
  if (!key) throw new Error('the phone got no key');
  phoneCookie = key;
  await phone.close();
});

test.afterAll(async () => {
  const { hotel } = fixtures();
  if (desk && headId) {
    await desk.request.post(`/api/v1/admin/department-heads/${headId}/end`, {
      headers: origin,
      data: { version: 1, effectiveTo: dayFromToday(0) },
    });
  }
  await desk?.close();
  await switchBack('time', hotel);
  await switchBack('roster', hotel);
});

test("Laura's day: reception, her own phone, a colleague, her head and the live board", async ({ page, browser }) => {
  test.setTimeout(150_000);
  const { step3 } = fixtures();
  const back = hhmm(nowMinutes() + 90);

  // KIO-02 at the reception phone: Laura starts work; her shift is planned.
  await page.context().addCookies([phoneCookie]);
  await page.goto('/kiosk');
  await expect(page.getByText('Bitte 4-stellige PIN eingeben')).toBeVisible({ timeout: 15_000 });
  await typePin(page, pin);
  await expect(page.getByText('Laura Akte')).toBeVisible();
  await expect(page.getByText('Nicht im Dienst')).toBeVisible();
  await expect(page.getByText('Keine Schicht im Dienstplan')).toHaveCount(0);
  await page.getByRole('button', { name: 'Dienst beginnen' }).click();
  await expect(page.getByText(/^Dienstbeginn \d{2}:\d{2} erfasst$/)).toBeVisible();
  await page.getByRole('button', { name: 'Zurück zur PIN-Eingabe' }).click();

  // EMP-04 on her own phone: in service at the reception phone; a pause started and ended here (T-7).
  const own = await signedIn(browser, step3.laura);
  await own.goto('/time');
  await expect(own.getByRole('heading', { name: 'Zeit & Status', exact: true })).toBeVisible();
  const card = own.locator('[data-time-card]');
  await expect(card).toHaveAttribute('data-time-card', 'IN_SERVICE');
  await expect(card).toContainText(phoneName);
  await shot(own, 'emp04');
  await own.getByRole('button', { name: 'Pause beginnen', exact: true }).click();
  await expect(own.getByText(/^Pause ab \d{2}:\d{2} erfasst$/)).toBeVisible();
  await expect(card).toHaveAttribute('data-time-card', 'PAUSE');
  await shot(own, 'emp04-pause');
  await own.getByRole('button', { name: 'Pause beenden', exact: true }).click();
  await expect(own.getByText(/^Pausenende \d{2}:\d{2} erfasst$/)).toBeVisible();
  await expect(card).toHaveAttribute('data-time-card', 'IN_SERVICE');

  // "Außer Haus" with a note and a return; "management only" is preselected (D-6).
  await own.getByRole('button', { name: 'Setzen: Außer Haus' }).click();
  const sheet = own.getByRole('dialog', { name: 'Außer Haus' });
  await sheet.getByLabel('Notiz (optional)').fill('Metro');
  await sheet.getByLabel('Voraussichtlich zurück um').fill(back);
  await sheet.getByLabel('Voraussichtlich zurück um').blur();
  await expect(sheet.getByRole('radio', { name: 'Nur für die Leitung sichtbar' })).toBeChecked();
  await shot(own, 'emp04-status-sheet');
  await sheet.getByRole('button', { name: 'Status setzen' }).click();
  await expect(own.getByText('Status gesetzt', { exact: true })).toBeVisible();
  await expect(card).toHaveAttribute('data-time-card', 'OUT_OF_HOUSE');
  const current = own.locator('[data-current-status="OUT_OF_HOUSE"]');
  await expect(current).toContainText('Metro');
  await expect(current).toContainText('Nur für die Leitung sichtbar');
  await shot(own, 'emp04-out-of-house');

  // EMP-08: a colleague sees her out of house, without the note (T-15).
  const colleague = await signedIn(browser, step3.nina);
  await colleague.goto('/time/colleagues');
  await expect(colleague.getByRole('heading', { name: 'Kollegen', exact: true })).toBeVisible();
  const seen = colleague.locator('[data-live-group="OUT_OF_HOUSE"] [data-colleague="Laura Akte"]');
  await expect(seen).toContainText('Außer Haus');
  await expect(seen).toContainText('Details nur für die Leitung');
  await expect(seen).not.toContainText('Metro');
  await shot(colleague, 'emp08');

  // DH-01: the head of her department sees the note (T-31, OQ-62).
  const head = await signedIn(browser, step3.uwe, DESKTOP);
  await head.goto('/department');
  await expect(head.getByRole('heading', { name: 'Abteilung', exact: true })).toBeVisible();
  const today = head.locator('[data-today-row="Laura Akte"]');
  await expect(today).toHaveAttribute('data-live', 'OUT_OF_HOUSE');
  await expect(today).toContainText(/Außer Haus seit \d{2}:\d{2} \(Metro\)/);
  // Nina has not started: her line has no live status.
  expect(await head.locator('[data-today-row="Nina Vertretung"]').getAttribute('data-live')).toBeNull();
  await shot(head, 'dh01-live');
  await head.context().close();

  // ADM-07: the hotel director opens "Zeit & Abwesenheiten" and lands on the live board (T-30).
  const board = await signedIn(browser, step3.hanna, DESKTOP);
  await board.getByRole('link', { name: 'Zeit & Abwesenheiten', exact: true }).first().click();
  await expect(board.getByRole('heading', { name: 'Status im Haus', exact: true })).toBeVisible();
  const laura = boardRow(board, 'Laura Akte');
  await expect(laura).toContainText('Außer Haus');
  await expect(laura).toContainText('Metro');
  if (paulStart) {
    await expect(board.getByText(`Kein Dienstbeginn: Paul Rueckkehr (geplant ${paulStart})`)).toBeVisible();
    await expect(board.getByRole('link', { name: 'Paul Rueckkehr anrufen' }).first()).toHaveAttribute('href', PHONE_CALL);
  }
  await shot(board, 'adm07');
  // Only deviations: Laura (on time, with a shift) leaves the list, Paul stays.
  await board.getByRole('button', { name: 'Nur Abweichungen zeigen' }).click();
  await expect(board.locator('[data-board-row="Laura Akte"]')).toHaveCount(0);
  if (paulStart) await expect(board.locator('[data-board-row="Paul Rueckkehr"]')).toBeVisible();
  await shot(board, 'adm07-deviations');
  await board.getByRole('button', { name: 'Alle zeigen' }).first().click();
  // Her row's details: the note, a call, and the director ends her status (T-14).
  await board.locator('[data-board-row="Laura Akte"]').getByRole('button', { name: 'Laura Akte' }).click();
  const details = board.locator('[data-row-sheet="Laura Akte"]');
  await expect(details).toContainText('Metro');
  await expect(details.getByRole('link', { name: 'Laura Akte anrufen' })).toHaveAttribute('href', PHONE_CALL);
  await shot(board, 'adm07-row');
  await details.getByRole('button', { name: 'Status beenden' }).click();
  await expect(board.getByText('Status von Laura Akte beendet')).toBeVisible();
  await expect(laura).toContainText('Im Dienst');

  // The colleague sees her in service again.
  await colleague.reload();
  await expect(colleague.locator('[data-live-group="IN_SERVICE"] [data-colleague="Laura Akte"]')).toBeVisible();

  // KIO-02 "Status setzen" at reception (T-33): out of house, back in 30 minutes; then work end, which ends it.
  await typePin(page, pin);
  await expect(page.getByText('Im Dienst', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Status setzen' }).click();
  await page.getByRole('button', { name: 'Außer Haus' }).click();
  await expect(page.getByRole('radio', { name: 'Nur die Leitung' })).toHaveAttribute('aria-checked', 'true');
  await shot(page, 'kio02-status');
  await page.getByRole('button', { name: 'In 30 Minuten' }).click();
  await expect(page.getByText('Status gesetzt: Außer Haus')).toBeVisible();
  await page.getByRole('button', { name: 'Zurück zur PIN-Eingabe' }).click();
  await typePin(page, pin);
  await page.getByRole('button', { name: 'Dienst beenden' }).click();
  await expect(page.getByText(/^Dienstende \d{2}:\d{2} erfasst$/)).toBeVisible();

  // She drops off the board and the colleagues list; her own phone says she is not in service.
  await board.reload();
  await expect(board.getByRole('heading', { name: 'Status im Haus', exact: true })).toBeVisible();
  await expect(board.locator('[data-board-row="Laura Akte"]')).toHaveCount(0);
  await colleague.reload();
  await expect(colleague.getByRole('heading', { name: 'Kollegen', exact: true })).toBeVisible();
  await expect(colleague.locator('[data-colleague="Laura Akte"]')).toHaveCount(0);
  await own.reload();
  await expect(own.locator('[data-time-card]')).toHaveAttribute('data-time-card', 'OFF');

  // The records: her two statuses, ended by the director and by work end; the session with one pause on her phone.
  const statuses = await systemRows<{ set_via: string; end_reason: string; ended_by_id: string; note: string | null; visibility: string }>(
    `SELECT set_via::text, end_reason::text, ended_by_id, note, visibility::text
       FROM presence_status_entries WHERE employee_id = $1 AND starts_at >= $2 ORDER BY starts_at`,
    [people.laura.employee_id, started],
  );
  expect(statuses).toEqual([
    { set_via: 'EMPLOYEE', end_reason: 'ENDED', ended_by_id: people.hanna.id, note: 'Metro', visibility: 'LEADERSHIP_ONLY' },
    { set_via: 'KIOSK', end_reason: 'WORK_END', ended_by_id: people.laura.id, note: null, visibility: 'LEADERSHIP_ONLY' },
  ]);
  const [record] = await systemRows<{ start: string; end: string; matched: boolean; pauses: string[] }>(
    `SELECT r.start_source::text AS start, r.end_source::text AS end, r.shift_key IS NOT NULL AS matched,
            ARRAY(SELECT p.start_source::text || '/' || p.end_source::text FROM time_record_pauses p WHERE p.time_record_id = r.id) AS pauses
       FROM time_record_current r WHERE r.employee_id = $1 AND r.start_at >= $2 ORDER BY r.start_at DESC LIMIT 1`,
    [people.laura.employee_id, started],
  );
  expect(record).toEqual({ start: 'KIOSK', end: 'KIOSK', matched: true, pauses: ['OWN_PHONE/OWN_PHONE'] });
  await own.context().close();
  await colleague.context().close();
  await board.context().close();
});

test('home office: a person with the right and a home-office shift starts and ends on their own phone', async ({ browser }) => {
  test.setTimeout(90_000);
  const { step3 } = fixtures();
  const own = await signedIn(browser, step3.nina);
  await own.goto('/time');
  await expect(own.locator('[data-home-office]')).toHaveAttribute('data-home-office', 'CAN_START');
  await shot(own, 'emp04-home-office-ready');
  await own.getByRole('button', { name: 'Im Home-Office beginnen' }).click();
  await expect(own.getByText(/^Home-Office-Beginn \d{2}:\d{2} erfasst$/)).toBeVisible();
  const card = own.locator('[data-time-card]');
  await expect(card).toHaveAttribute('data-time-card', 'HOME_OFFICE');
  await shot(own, 'emp04-home-office');

  // The board shows her in home office.
  const board = await signedIn(browser, step3.hanna, DESKTOP);
  await board.goto('/admin/time/live');
  await expect(boardRow(board, 'Nina Vertretung')).toContainText('Home-Office');

  await own.getByRole('button', { name: 'Im Home-Office beenden' }).click();
  await expect(own.getByText(/^Home-Office-Ende \d{2}:\d{2} erfasst$/)).toBeVisible();
  await expect(card).toHaveAttribute('data-time-card', 'OFF');
  await board.reload();
  await expect(board.getByRole('heading', { name: 'Status im Haus', exact: true })).toBeVisible();
  await expect(board.locator('[data-board-row="Nina Vertretung"]')).toHaveCount(0);

  const [record] = await systemRows<{ home: boolean; start: string; end: string; matched: boolean }>(
    `SELECT is_home_office AS home, start_source::text AS start, end_source::text AS end, shift_key IS NOT NULL AS matched
       FROM time_record_current WHERE employee_id = $1 AND start_at >= $2 ORDER BY start_at DESC LIMIT 1`,
    [people.nina.employee_id, started],
  );
  expect(record).toEqual({ home: true, start: 'HOME_OFFICE_PHONE', end: 'HOME_OFFICE_PHONE', matched: true });
  await own.context().close();
  await board.context().close();
});
