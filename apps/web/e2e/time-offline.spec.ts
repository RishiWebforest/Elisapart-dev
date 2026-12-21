// Build step 6, part 4 in a real browser (docs/plans/time-clock-part4.md, slice 4e; T-25 to T-28, T-42 to T-48, P4-4,
// P4-5). At reception the network goes: the reception phone reloads from what it kept, Laura types her PIN and starts
// work ("offline erfasst"); the network comes back and the phone sends the kept press. The hotel director sees the
// sending on the live board (ADM-07) and the records page (ADM-08), and marks it looked at. A sending from a phone
// whose clock runs 10 minutes slow becomes a correction (ADM-09, ADM-10) that the director approves with the phone's
// time. Then the hotel's settings (ADM-18): Heiligabend added as the hotel's own half day, the roster grid showing it
// and Karfreitag, home office given to a person and taken away, a confirmation deadline of 24 hours, which Central
// sees under "Hotel-Abweichungen" (SA-20). The setup is made through the routes the screens use.
import { expect, test, type Browser, type BrowserContext, type Cookie, type Page } from '@playwright/test';
import { v7 } from 'uuid';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { dayFromToday, fixtures, shot, signIn, systemQuery, systemRows, typedDay } from './helpers';

config({ path: resolve(import.meta.dirname, '../../../.env.test'), quiet: true });

const DESKTOP = { viewport: { width: 1440, height: 1024 }, isMobile: false, hasTouch: false, locale: 'de-DE' } as const;

interface Person {
  id: string;
  employee_id: string;
}

/** The roster and the time module are switched on in the hotel for these flows only, and put back after. */
const before = new Map<string, string | null>();
let federalStateBefore: string | null = null;
let desk: BrowserContext;
let origin: { origin: string };
let pin = '';
let phoneCookie: Cookie;
let phoneName = '';
let deviceId = '';
/** Laura's shift today, removed and the week published again after the flows (later flows plan her day themselves). */
let shiftId = '';
let started: Date;
let people: Record<'laura' | 'paul' | 'hanna', Person>;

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
/** Karfreitag of a year: two days before Easter Sunday (the Gregorian computus). */
const goodFriday = (year: number) => {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day - 2)).toISOString().slice(0, 10);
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

/** Whether the phone's storage holds an offline list with people (read only: a missing store is not made). */
const listKept = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<boolean>((done) => {
        const opened = indexedDB.open('elisapart-kiosk');
        opened.onupgradeneeded = () => opened.transaction?.abort();
        opened.onerror = () => done(false);
        opened.onsuccess = () => {
          const db = opened.result;
          if (!db.objectStoreNames.contains('kept')) return (db.close(), done(false));
          const read = db.transaction('kept').objectStore('kept').get('phone');
          read.onsuccess = () => {
            db.close();
            done(Boolean((read.result as { list?: { list?: { people?: unknown[] } } } | undefined)?.list?.list?.people?.length));
          };
          read.onerror = () => (db.close(), done(false));
        };
      }),
  );

test.beforeAll(async ({ browser }) => {
  // The board, the records and the sync read "today": the flow does not run across midnight or on a clock-change day.
  test.skip(nearMidnightOrClockChange(), 'Berlin time is near midnight or today the clock changes');
  test.setTimeout(90_000);
  const { admin, hotel, step3 } = fixtures();
  started = new Date();
  await switchOn('roster', hotel, admin.id);
  await switchOn('time', hotel, admin.id);
  // The hotel lies in Brandenburg (T-27), so its statutory holidays are known.
  const [unit] = await systemRows<{ federal_state: string | null }>(`SELECT federal_state FROM units WHERE id = $1`, [hotel]);
  federalStateBefore = unit?.federal_state ?? null;
  await systemQuery(`UPDATE units SET federal_state = 'DE-BB' WHERE id = $1`, [hotel]);

  const personOf = async (email: string) => {
    const [row] = await systemRows<Person>(`SELECT id, employee_id FROM users WHERE email = $1`, [email]);
    if (!row?.employee_id) throw new Error(`no employee record for ${email}`);
    return row;
  };
  people = { laura: await personOf(step3.laura), paul: await personOf(step3.paul), hanna: await personOf(step3.hanna) };
  const [reception] = await systemRows<{ id: string }>(
    `SELECT ud.id FROM unit_departments ud JOIN departments d ON d.id = ud.department_id WHERE ud.unit_id = $1 AND d.code = 'E3'`,
    [hotel],
  );

  desk = await browser.newContext(DESKTOP);
  const page = await desk.newPage();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  origin = { origin: new URL(page.url()).origin };

  // The reception phone first (its offline buffer is on by default, D-7), so the PIN given next gets its check value
  // for this phone (T-42).
  phoneName = `Rezeption offline ${Date.now().toString(36).slice(-4)}`;
  deviceId = v7();
  const phone = await browser.newContext();
  const phonePage = await phone.newPage();
  await signIn(phonePage, admin.email);
  await expect(phonePage.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const registered = await phonePage.request.post(`/api/v1/kiosk/devices/${deviceId}`, {
    headers: origin,
    data: { unitId: hotel, name: phoneName, idleReturnSeconds: 60, displayLocale: 'de' },
  });
  expect(registered.status(), await registered.text()).toBe(201);
  const key = (await phone.cookies()).find((cookie) => cookie.name.endsWith('ep_kiosk'));
  if (!key) throw new Error('the phone got no key');
  phoneCookie = key;
  await phone.close();

  // Laura's PIN (ADM-20's PIN card).
  const given = await page.request.post(`/api/v1/admin/employees/${people.laura.employee_id}/kiosk-pin`, { headers: origin });
  expect(given.status()).toBe(201);
  pin = (await given.json()).data.pin;

  // Today's published roster: Laura at reception from just after now for four hours, so her start is never late.
  const today = dayFromToday(0);
  const from = nowMinutes() - (nowMinutes() % 5) + 10;
  shiftId = v7();
  const saved = await page.request.put(`/api/v1/admin/roster/shifts/${shiftId}`, {
    headers: origin,
    data: {
      unitId: hotel,
      employeeId: people.laura.employee_id,
      shiftDate: today,
      startTime: hhmm(from),
      endTime: hhmm(from + 240),
      endsNextDay: from + 240 >= 1440,
      unitDepartmentId: reception?.id,
      isHomeOffice: false,
    },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const weeks = await systemRows<{ id: string; version: number }>(
    `SELECT id, version FROM roster_weeks WHERE unit_id = $1 AND week_start = $2`,
    [hotel, mondayOf(today)],
  );
  const published = await page.request.post(`/api/v1/admin/roster/publications/${v7()}`, {
    headers: origin,
    data: { unitId: hotel, weeks: weeks.map((week) => ({ weekId: week.id, version: week.version })) },
  });
  expect(published.status(), await published.text()).toBe(200);
});

test.afterAll(async () => {
  const { hotel } = fixtures();
  // The hotel follows Central's confirmation deadline again; the phone is revoked.
  if (desk) {
    const page = desk.pages()[0];
    if (page) {
      await page.request.put('/api/v1/admin/time/deadline', { headers: origin, data: { unitId: hotel, central: true } });
      const [shift] = await systemRows<{ version: number; week: string }>(
        `SELECT version, roster_week_id AS week FROM shifts WHERE id = $1`,
        [shiftId],
      );
      if (shift) {
        await page.request.post(`/api/v1/admin/roster/shifts/${shiftId}/remove`, { headers: origin, data: { version: shift.version } });
        const [week] = await systemRows<{ version: number }>(`SELECT version FROM roster_weeks WHERE id = $1`, [shift.week]);
        await page.request.post(`/api/v1/admin/roster/publications/${v7()}`, {
          headers: origin,
          data: { unitId: hotel, weeks: [{ weekId: shift.week, version: week?.version }] },
        });
      }
      const [device] = await systemRows<{ version: number }>(`SELECT version FROM kiosk_devices WHERE id = $1`, [deviceId]);
      if (device) {
        await page.request.post(`/api/v1/admin/kiosk-devices/${deviceId}/revoke`, { headers: origin, data: { version: device.version } });
      }
    }
  }
  await desk?.close();
  await systemQuery(`UPDATE units SET federal_state = $2 WHERE id = $1`, [hotel, federalStateBefore]);
  await switchBack('time', hotel);
  await switchBack('roster', hotel);
});

test('offline at reception: Laura starts work, the phone syncs, the director looks at it; a slow clock becomes a correction', async ({
  page,
  browser,
}) => {
  test.setTimeout(150_000);
  const { step3 } = fixtures();
  const today = dayFromToday(0);

  // KIO-01 online: the phone fetches its offline list and keeps its page for a reload without network.
  await page.context().addCookies([phoneCookie]);
  const list = page.waitForResponse((r) => r.url().includes('/api/v1/kiosk/offline-list'));
  await page.goto('/kiosk');
  await expect(page.getByText('Bitte 4-stellige PIN eingeben')).toBeVisible({ timeout: 15_000 });
  expect((await list).status()).toBe(200);
  await expect.poll(() => listKept(page), { timeout: 15_000 }).toBe(true);
  await expect
    .poll(() => page.evaluate(async () => Boolean(await caches.match('/kiosk', { ignoreVary: true }))), { timeout: 15_000 })
    .toBe(true);

  // The network goes; the page reloads from what the phone kept (T-28).
  await page.context().setOffline(true);
  await page.reload();
  await expect(page.getByText('Offline – Buchungen werden zwischengespeichert')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Offline – Buchung wird später synchronisiert')).toBeVisible();
  await shot(page, 'kio01-offline');

  // KIO-02 offline: the PIN is checked on the phone; the work start is kept (T-25, T-26).
  await typePin(page, pin);
  await expect(page.getByText('Laura Akte')).toBeVisible();
  await expect(page.getByText('Nicht im Dienst')).toBeVisible();
  await page.getByRole('button', { name: 'Dienst beginnen' }).click();
  await expect(page.getByText(/^Dienstbeginn \d{2}:\d{2} offline erfasst$/)).toBeVisible();
  await expect(page.getByText('Gerätezeit. Wird synchronisiert, sobald das Gerät wieder online ist.')).toBeVisible();
  await shot(page, 'kio02-offline-recorded');
  const none = await systemRows(`SELECT 1 FROM clock_events WHERE employee_id = $1 AND received_at >= $2`, [
    people.laura.employee_id,
    started,
  ]);
  expect(none).toHaveLength(0);

  // The network is back: the kept press is sent and booked at the moment it was pressed, marked offline (P4-1).
  const sync = page.waitForResponse((r) => r.url().includes('/api/v1/kiosk/sync/') && r.request().method() === 'POST', {
    timeout: 45_000,
  });
  await page.context().setOffline(false);
  expect((await sync).status()).toBe(200);
  const [record] = await systemRows<{ start: string; offline: boolean; open: boolean }>(
    `SELECT start_source::text AS start, captured_offline AS offline, end_at IS NULL AS open
       FROM time_record_current WHERE employee_id = $1 AND start_at >= $2 ORDER BY start_at DESC LIMIT 1`,
    [people.laura.employee_id, started],
  );
  expect(record).toEqual({ start: 'KIOSK', offline: true, open: true });
  await expect(page.getByText('Offline – Buchungen werden zwischengespeichert')).toHaveCount(0);

  // ADM-07: the sending waits to be looked at; Laura's row says "offline erfasst" (T-43, 4d-2).
  const director = await signedIn(browser, step3.hanna, DESKTOP);
  await director.goto('/admin/time/live');
  await expect(director.getByRole('heading', { name: 'Status im Haus', exact: true })).toBeVisible();
  const [batch] = await systemRows<{ id: string }>(`SELECT id FROM kiosk_sync_batches WHERE kiosk_device_id = $1`, [deviceId]);
  if (!batch) throw new Error('no sending');
  const notice = director.locator(`[data-sync-batch="${batch.id}"]`);
  await expect(notice).toContainText('1 Offline-Buchung synchronisiert – bitte prüfen');
  await expect(notice).toContainText(phoneName);
  await expect(director.locator('tr').filter({ has: director.locator('[data-board-row="Laura Akte"]') })).toContainText('offline erfasst');
  await shot(director, 'adm07-sync');

  // ADM-08: the row says "Prüfen" with when it was synchronised; marked looked at, it keeps "Offline erfasst".
  await director.goto('/admin/time/records');
  await expect(director.getByRole('heading', { name: 'Zeiterfassung', exact: true })).toBeVisible();
  const rows = director.locator('tr').filter({ has: director.locator(`[data-record-row="Laura Akte ${today}"]`) });
  const checking = rows.filter({ hasText: 'Prüfen' });
  await expect(checking).toHaveCount(1);
  await expect(checking).toContainText(/synchronisiert \d{2}:\d{2}, Gerätezeit/);
  await shot(director, 'adm08-sync');
  await director.locator(`[data-sync-batch="${batch.id}"]`).getByRole('button', { name: 'Als geprüft markieren' }).click();
  await expect(director.locator(`[data-sync-batch="${batch.id}"]`)).toHaveCount(0);
  await expect(rows.filter({ hasText: 'Prüfen' })).toHaveCount(0);
  await expect(rows.filter({ hasText: 'Offline erfasst' })).toHaveCount(1);
  const [reviewed] = await systemRows<{ by: string }>(`SELECT reviewed_by_id AS by FROM kiosk_sync_batches WHERE id = $1`, [batch.id]);
  expect(reviewed?.by).toBe(people.hanna.id);

  // A phone whose clock runs 10 minutes slow sends Laura's work end: not booked, a correction with the phone's time
  // instead (T-26, P4-4), which the director approves on ADM-09 and ADM-10.
  const [active] = await systemRows<{ id: string }>(`SELECT id FROM kiosk_pins WHERE employee_id = $1 AND revoked_at IS NULL`, [
    people.laura.employee_id,
  ]);
  const sentAt = new Date(Date.now() - 10 * 60_000);
  const slow = await page.request.post(`/api/v1/kiosk/sync/${v7()}`, {
    headers: origin,
    data: {
      sentAt: sentAt.toISOString(),
      events: [
        {
          clientEventId: v7(),
          employeeId: people.laura.employee_id,
          pinId: active?.id,
          action: 'WORK_END',
          deviceRecordedAt: sentAt.toISOString(), // with the skew taken out: now, after her offline start
        },
      ],
    },
  });
  expect(slow.status(), await slow.text()).toBe(200);
  const [conflict] = await systemRows<{ number: string }>(
    `SELECT number FROM correction_requests
      WHERE employee_id = $1 AND origin = 'SYSTEM_OFFLINE_CONFLICT' AND state = 'PENDING' AND created_at >= $2`,
    [people.laura.employee_id, started],
  );
  if (!conflict) throw new Error('no correction from the conflict');
  await director.goto('/admin/time/corrections');
  await expect(director.getByRole('heading', { name: 'Korrekturen', exact: true })).toBeVisible();
  const cell = director.locator(`[data-correction-row="${conflict.number}"]`);
  await expect(director.locator('tr').filter({ has: cell })).toContainText('offline erfasst, bei der Synchronisierung nicht übernommen');
  await cell.locator('button').first().click();
  const sheet = director.locator(`[data-decision-sheet="${conflict.number}"]`);
  await expect(sheet).toContainText('Offline am Rezeptionsgerät erfasst');
  await sheet.locator('select').selectOption({ label: 'Technisch' });
  await shot(director, 'adm10-offline');
  await director.getByRole('button', { name: 'Genehmigen', exact: true }).last().click();
  await expect(director.getByText(`${conflict.number} genehmigt.`, { exact: false })).toBeVisible();
  const [closed] = await systemRows<{ end: string; offline: boolean }>(
    `SELECT end_source::text AS end, captured_offline AS offline
       FROM time_record_current WHERE employee_id = $1 AND start_at >= $2 ORDER BY start_at DESC LIMIT 1`,
    [people.laura.employee_id, started],
  );
  expect(closed).toEqual({ end: 'CORRECTION', offline: true });
  await director.context().close();
});

test("the hotel's settings: a holiday of its own, home office, a stricter deadline that Central sees", async ({ browser }) => {
  test.setTimeout(120_000);
  const { admin, hotel, step3 } = fixtures();
  const year = Number(dayFromToday(0).slice(0, 4));
  const christmasEve = `${year}-12-24`;

  // ADM-18: Heiligabend as the hotel's own half day (T-44).
  const director = await signedIn(browser, step3.hanna, DESKTOP);
  await director.goto('/admin/time/settings');
  await expect(director.locator(`[data-holiday="${year}-12-25"]`)).toBeVisible();
  await director.getByRole('button', { name: 'Feiertag hinzufügen (hotelspezifisch)' }).click();
  const add = director.getByRole('dialog', { name: 'Feiertag hinzufügen (hotelspezifisch)' });
  await add.getByLabel('Datum').fill(typedDay(christmasEve));
  await add.getByLabel('Datum').blur();
  await add.getByLabel('Name').fill('Heiligabend');
  await add.getByLabel('Halber Tag').check();
  await add.getByRole('button', { name: 'Speichern' }).click();
  await expect(add).toBeHidden();
  const added = director.locator(`[data-holiday="${christmasEve}"]`);
  await expect(added).toContainText('Heiligabend (halber Tag)');
  await expect(added).toContainText('Hotel');
  await shot(director, 'adm18-holidays');

  // The roster grid (T-45): Heiligabend tagged "Hotel" in its week, Karfreitag "Feiertag" in its.
  await director.goto(`/admin/roster?week=${christmasEve}`);
  await expect(director.locator('[data-holiday-tag="hotel"]:visible').first()).toBeVisible();
  await expect(director.locator('[data-holiday-note]')).toContainText('Heiligabend (halber Tag)');
  const friday = goodFriday(year + 1);
  await director.goto(`/admin/roster?week=${friday}`);
  await expect(director.locator('[data-holiday-tag="statutory"]:visible').first()).toBeVisible();
  await expect(director.locator('[data-holiday-note]')).toContainText('Karfreitag');
  await shot(director, 'adm02-holidays');

  // ADM-18: home office given to Paul, then taken away with a reason (T-46).
  await director.goto('/admin/time/settings');
  const paul = director.locator(`[data-home-office="${people.paul.employee_id}"]`);
  await expect(paul).toContainText('nicht freigegeben');
  await paul.getByRole('switch', { name: 'Home-Office für Paul Rueckkehr' }).click();
  await expect(paul).toContainText('freigegeben seit');
  await shot(director, 'adm18-home-office');
  await paul.getByRole('switch', { name: 'Home-Office für Paul Rueckkehr' }).click();
  const revoke = director.getByRole('dialog', { name: 'Home-Office-Freigabe entziehen' });
  await revoke.getByLabel('Grund').fill('Arbeitet wieder ganz im Haus.');
  await revoke.getByRole('button', { name: 'Entziehen' }).click();
  await expect(revoke).toBeHidden();
  await expect(paul).toContainText('nicht freigegeben');

  // ADM-18: the confirmation deadline, 24 hours before the shift instead of Central's "before the shift starts" (T-47).
  await director.getByRole('button', { name: 'Abweichung ändern' }).click();
  const deadline = director.getByRole('dialog', { name: 'Bestätigungsfrist' });
  await deadline.getByRole('radio', { name: 'Hotel-Abweichung' }).click();
  await deadline.locator('#deadline-mode').selectOption('HOURS_BEFORE_SHIFT');
  await deadline.getByLabel('Stunden vor Schichtbeginn', { exact: true }).fill('24');
  await deadline.getByRole('button', { name: 'Speichern' }).click();
  await expect(deadline).toBeHidden();
  await expect(director.locator('[data-deadline="hotel"]')).toContainText('24 Stunden vor Schichtbeginn');
  await shot(director, 'adm18-deadline');
  await director.context().close();

  // SA-20: Central sees the hotel under "Hotel-Abweichungen" (T-48).
  const central = await signedIn(browser, admin.email, DESKTOP);
  await central.goto('/settings/time');
  await central.getByRole('button', { name: 'Hotel-Abweichungen' }).click();
  const differences = central.getByRole('dialog', { name: 'Hotel-Abweichungen' });
  await expect(differences.locator(`[data-difference="roster.ack.deadlineMode:${hotel}"]`)).toBeVisible();
  await shot(central, 'sa20-differences');
  await central.context().close();
});
