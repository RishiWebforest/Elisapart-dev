// Build step 6, part 3 (docs/plans/time-clock-part3.md), slice 3b-2: where a correction waits and what it tells. T-39: an
// open correction is a request in My Approvals, listed, counted and told only to who may decide it (the management, or
// the head of the record's department), never to the person it is about (also an automatic one, asked by nobody);
// closed by the decision, cancelled by the withdrawal. The person's messages: complete an automatic request, the
// decision (with "−1 MAX-Punkt" from the threshold on), the management's change of their record.
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AppError,
  assignPin,
  buildAuthContext,
  clearGrantCache,
  clock,
  completeCorrection,
  createDepartment,
  createEmployee,
  decideCorrection,
  disconnectDb,
  editRecord,
  exportContent,
  getApproval,
  getEmployee,
  identify,
  linkAccount,
  listApprovals,
  newId,
  publishWeeks,
  recordHistoryPage,
  registerKioskDevice,
  requestCorrection,
  requestPersonExport,
  saveShift,
  search,
  setDepartmentHead,
  setUnitDepartment,
  withdrawCorrection,
  type ClockAction,
  type CorrectionInput,
} from '../src';
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { indexSearch, ownerPool, ownerQuery, runExports } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const pool = ownerPool();
const code = (error: unknown) => {
  if (!(error instanceof AppError)) return `non-app-error: ${String(error).slice(0, 200)}`;
  const detail = error.details?.[0];
  return detail && (error.code === 'VALIDATION_ERROR' || error.code === 'INVALID_STATE')
    ? `${error.code}:${detail.field}.${detail.code}`
    : error.code;
};
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
let unitId: string;
let superAdmin: string;
let director: string;
let front: string;
let house: string;
let functionId: string;
let phone: { id: string; unitId: string };
let counter = 0;

/** A Wednesday some weeks ahead, away from the month's edges, and the days around it. */
const DAY = (() => {
  const d = new Date(`${dayFromToday(49)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 2);
  if (d.getUTCDate() < 3) d.setUTCDate(d.getUTCDate() + 7);
  if (d.getUTCDate() > 26) d.setUTCDate(d.getUTCDate() - 7);
  return d.toISOString().slice(0, 10);
})();
const t = (hhmm: string, day = DAY) => berlinDayTime(day, hhmm);
const EVENING = t('20:00');
/** A reader's context with its clock at the day's evening. */
const at = async (userId: string, now = EVENING) => ({ ...(await as(userId)), now });

interface Person {
  employeeId: string;
  account: string;
  pin: string;
}

async function person(firstName: string, department = front): Promise<Person> {
  counter += 1;
  const sa = await as(superAdmin);
  const employee = await createEmployee(sa, newId(), {
    employeeNumber: `KP-${tag}-${counter}`,
    firstName,
    lastName: `Freigabe ${tag}`,
    email: `kp-${newId()}@example.test`,
    phone: '+49 331 555 7373',
    entryDate: dayFromToday(-100),
    unitId,
    unitDepartmentId: department,
    functionValueId: functionId,
  });
  const { pin } = await assignPin(sa, employee.id);
  const account = await createUser();
  await assignRole(account, 'EMP', unitId);
  await linkAccount(sa, employee.id, { version: (await getEmployee(sa, employee.id)).version, userId: account });
  clearGrantCache();
  return { employeeId: employee.id, account, pin };
}

const weekStart = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d;
};

async function shift(employeeId: string, start: string, end: string, day = DAY) {
  const ctx = await as(director);
  await saveShift(ctx, newId(), { unitId, employeeId, shiftDate: day, startTime: start, endTime: end, endsNextDay: false });
  const weeks = await system((tx) => tx.rosterWeek.findMany({ where: { unitId, weekStart: weekStart(day) } }));
  await publishWeeks(ctx, newId(), { unitId, weeks: weeks.map((w) => ({ weekId: w.id, version: w.version })) });
}

async function press(p: Person, action: ClockAction, hhmm: string) {
  const k = { deviceId: phone.id, unitId: phone.unitId, now: t(hhmm) };
  return clock(k, newId(), { ticket: (await identify(k, p.pin)).ticket, action });
}

/** A worked day: start, a pause, end. */
async function worked(p: Person, start: string, end: string, pause?: [string, string]) {
  await press(p, 'WORK_START', start);
  if (pause) {
    await press(p, 'PAUSE_START', pause[0]);
    await press(p, 'PAUSE_END', pause[1]);
  }
  await press(p, 'WORK_END', end);
}

const current = async (employeeId: string) => {
  const rows = await system((tx) =>
    tx.timeRecord.findMany({ where: { employeeId }, orderBy: { versionNo: 'desc' }, include: { pauses: { orderBy: { startAt: 'asc' } } } }),
  );
  return rows[0] as NonNullable<(typeof rows)[number]>;
};

const ask = (p: Person, input: Partial<CorrectionInput> & Pick<CorrectionInput, 'target'>, id = newId()) =>
  at(p.account).then((ctx) =>
    requestCorrection(ctx, id, { unitId, workDate: DAY, requestedValue: {}, reason: 'Vergessen', ...input } as CorrectionInput),
  );

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitId = await createUnit('KAP');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitId);
  clearGrantCache();
  await moduleLive(unitId, ['roster', 'time'], superAdmin);
  const sa = await as(superAdmin);
  const depFront = await createDepartment(sa, newId(), { code: `PF${tag}`.toUpperCase().slice(0, 10), name: `Front ${tag}` });
  const depHouse = await createDepartment(sa, newId(), { code: `PH${tag}`.toUpperCase().slice(0, 10), name: `Haus ${tag}` });
  front = (await setUnitDepartment(sa, unitId, depFront.id, true)).inUnit?.unitDepartmentId as string;
  house = (await setUnitDepartment(sa, unitId, depHouse.id, true)).inUnit?.unitDepartmentId as string;
  const id = newId();
  await registerKioskDevice(sa, id, { unitId, name: 'Rezeption', idleReturnSeconds: 20, displayLocale: 'de' });
  phone = { id, unitId };
});

afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

/** A head of a department who decides its corrections (the right with DEPARTMENT, by hand). */
async function head(p: Person, department: string) {
  await setDepartmentHead(await as(superAdmin), newId(), {
    unitDepartmentId: department,
    employeeId: p.employeeId,
    effectiveFrom: dayFromToday(0),
  });
  await system((tx) =>
    tx.permissionOverride.create({
      data: {
        id: newId(),
        userId: p.account,
        permissionKey: 'time.correction_decide',
        effect: 'GRANT',
        recordScope: 'DEPARTMENT',
        scopeType: 'UNIT',
        scopeUnitId: unitId,
        reason: 'heads decide (by hand, decision of 31 Oct 2026)',
        grantedById: superAdmin,
      } as never,
    }),
  );
  clearGrantCache();
}

const approvalOf = (entityId: string) =>
  system((tx) => tx.approvalRequest.findFirstOrThrow({ where: { entityType: 'CorrectionRequest', entityId } }));
const listed = async (userId: string) =>
  (await listApprovals(await at(userId), { source: 'time.correction', limit: 100 })).items.map((i) => i.entityId);

const jobsFor = (recordId: string, event: string) =>
  ownerQuery<{ data: unknown }>(
    pool,
    `SELECT data FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'recordId' = $1 AND data->>'event' = $2`,
    [recordId, event],
  );
/** The worker's part: writes the messages of the jobs asked for; answers who got one, with its values. */
async function fanOut(recordId: string, event: string) {
  const { runFanout } = await import('../src/platform/notifications/fanout.service');
  for (const job of await jobsFor(recordId, event)) await runFanout(job.data as Parameters<typeof runFanout>[0]);
  return ownerQuery<{ recipient_user_id: string; params: Record<string, string> }>(
    pool,
    `SELECT recipient_user_id, params FROM notifications WHERE entity_id = $1 AND event_type_key = $2`,
    [recordId, event],
  );
}

describe('T-39: My Approvals', () => {
  it('waits for the management and the head of its department, never for the person; closed and cancelled with it', async () => {
    const hanna = await person('Hanna');
    const henrik = await person('Henrik', house);
    const ole = await person('Ole');
    const paul = await person('Paul', house);
    await head(hanna, front);
    await head(henrik, house);
    for (const p of [hanna, ole, paul]) {
      await shift(p.employeeId, '08:00', '16:00');
      await worked(p, '08:00', '16:00');
    }
    const made = new Map<string, { id: string; version: number }>();
    for (const p of [hanna, ole, paul]) {
      const record = await current(p.employeeId);
      made.set(
        p.employeeId,
        await ask(p, { recordKey: record.recordKey, target: 'WORK_END', requestedValue: { at: t('16:10').toISOString() } }),
      );
    }
    const oles = made.get(ole.employeeId) as { id: string; version: number };
    const hannas = made.get(hanna.employeeId) as { id: string; version: number };
    const pauls = made.get(paul.employeeId) as { id: string; version: number };
    const request = await approvalOf(oles.id);
    expect(request).toMatchObject({
      source: 'time.correction',
      unitId,
      unitDepartmentId: front,
      subjectEmployeeId: ole.employeeId,
      status: 'FOR_APPROVAL',
      requestedById: ole.account,
    });
    expect(request.summary).toContain('Ole');
    expect(await listed(director)).toEqual(expect.arrayContaining([oles.id, hannas.id, pauls.id]));
    expect(await listed(hanna.account)).toEqual(expect.arrayContaining([oles.id]));
    expect(await listed(hanna.account)).not.toContain(hannas.id);
    expect(await listed(hanna.account)).not.toContain(pauls.id);
    expect(await listed(henrik.account)).toEqual([pauls.id]);
    expect(await listed(ole.account)).toEqual([]);
    expect((await listApprovals(await at(henrik.account))).counts['time.correction']).toBe(1);
    expect(await answer(getApproval(await at(hanna.account), (await approvalOf(hannas.id)).id))).toBe('NOT_FOUND');
    expect((await getApproval(await at(director), (await approvalOf(hannas.id)).id)).may.decide).toBe(true);
    // Who is told: the deciders of the department and the management, not another head, not the person.
    const told = (await fanOut(request.id, 'approvals.requested')).map((m) => m.recipient_user_id);
    expect(told).toEqual(expect.arrayContaining([hanna.account, director]));
    expect(told).not.toContain(henrik.account);
    expect(told).not.toContain(ole.account);
    const toldOwn = (await fanOut((await approvalOf(hannas.id)).id, 'approvals.requested')).map((m) => m.recipient_user_id);
    expect(toldOwn).toContain(director);
    expect(toldOwn).not.toContain(hanna.account);
    // Decided: closed with the source's word; withdrawn: cancelled.
    await decideCorrection(await at(hanna.account), oles.id, { outcome: 'APPROVE', cause: 'TECHNICAL', version: oles.version });
    expect(await approvalOf(oles.id)).toMatchObject({ status: 'APPROVED', outcome: 'APPROVE', decidedById: hanna.account });
    await withdrawCorrection(await at(paul.account), pauls.id, { version: pauls.version });
    expect(await approvalOf(pauls.id)).toMatchObject({ status: 'CANCELLED', reason: 'withdrawn' });
    expect(await listed(henrik.account)).toEqual([]);
  });
});

describe('the person’s messages', () => {
  it('complete an automatic one; the decision with the MAX point from the threshold; the management’s change', async () => {
    const vera = await person('Vera');
    await shift(vera.employeeId, '08:00', '16:00');
    await press(vera, 'WORK_START', '08:00');
    await press(vera, 'PAUSE_START', '12:00');
    await press(vera, 'WORK_END', '16:00');
    const record = await current(vera.employeeId);
    const automatic = await system((tx) => tx.correctionRequest.findFirstOrThrow({ where: { recordKey: record.recordKey } }));
    expect(await approvalOf(automatic.id)).toMatchObject({
      requestedById: null,
      subjectEmployeeId: vera.employeeId,
      status: 'FOR_APPROVAL',
    });
    const complete = await fanOut(automatic.id, 'time.correction.complete');
    expect(complete.map((m) => [m.recipient_user_id, m.params.target])).toEqual([[vera.account, 'PAUSE_END']]);
    // Three employee-caused approvals in the month: the third costs a point (threshold 3).
    const done = await completeCorrection(await at(vera.account), automatic.id, {
      requestedValue: { at: t('12:30').toISOString() },
      reason: 'Vergessen',
      version: automatic.version,
    });
    const start = await ask(vera, { recordKey: record.recordKey, target: 'WORK_START', requestedValue: { at: t('07:50').toISOString() } });
    const end = await ask(vera, { recordKey: record.recordKey, target: 'WORK_END', requestedValue: { at: t('16:20').toISOString() } });
    const dir = await at(director);
    const order = [
      [done.id, done.version],
      [start.id, start.version],
      [end.id, end.version],
    ] as const;
    for (const [id, version] of order) await decideCorrection(dir, id, { outcome: 'APPROVE', cause: 'EMPLOYEE', version });
    const maxOf = async (id: string) =>
      (await fanOut(id, 'time.correction.decided')).map((m) => [m.recipient_user_id, m.params.outcome, m.params.max]);
    expect(await maxOf(done.id)).toEqual([[vera.account, 'APPROVE', 'no']]);
    expect(await maxOf(end.id)).toEqual([[vera.account, 'APPROVE', 'yes']]);
    // A rejection tells the reason.
    const late = await current(vera.employeeId);
    const third = await ask(vera, { recordKey: late.recordKey, target: 'WORK_START', requestedValue: { at: t('07:40').toISOString() } });
    await decideCorrection(dir, third.id, { outcome: 'REJECT', reason: 'Kein Beleg', version: third.version });
    expect((await fanOut(third.id, 'time.correction.decided')).map((m) => [m.params.outcome, m.params.reason])).toEqual([
      ['REJECT', 'Kein Beleg'],
    ]);
    // The management changes the record: the person is told, on the record.
    const now = await current(vera.employeeId);
    await editRecord(dir, now.recordKey, {
      unitId,
      changes: { endAt: t('16:30').toISOString() },
      cause: 'ADMIN',
      reason: 'Übergabe',
      version: now.versionNo,
    });
    expect((await fanOut(now.recordKey, 'time.record.changed')).map((m) => [m.recipient_user_id, m.params.reason])).toEqual([
      [vera.account, 'Übergabe'],
    ]);
  });
});

describe('Slice 3b-2: the panels, the person export and search', () => {
  it('history only to who may open the page; the export’s time sheets; a correction found by its number', async () => {
    const ida = await person('Ida');
    const other = await person('Olaf');
    await shift(ida.employeeId, '09:00', '17:00');
    await press(ida, 'WORK_START', '09:00');
    await press(ida, 'PAUSE_START', '12:00');
    await press(ida, 'WORK_END', '17:00');
    const record = await current(ida.employeeId);
    const automatic = await system((tx) => tx.correctionRequest.findFirstOrThrow({ where: { recordKey: record.recordKey } }));
    // The History panel asks the record's own read: the person and the management, never a colleague.
    for (const [type, id] of [
      ['CorrectionRequest', automatic.id],
      ['TimeRecord', record.recordKey],
    ] as const) {
      expect(await answer(recordHistoryPage(await at(ida.account), type, id))).toBe('ok');
      expect(await answer(recordHistoryPage(await at(director), type, id))).toBe('ok');
      expect(await answer(recordHistoryPage(await at(other.account), type, id))).toBe('NOT_FOUND');
    }
    // The person export's part "work": the record's versions, the correction, by the person only.
    const jobId = newId();
    await requestPersonExport(await as(superAdmin), ida.account, jobId, { parts: ['work'], tableFormat: 'CSV', reason: 'Auskunft' });
    await runExports();
    const files = unzipSync(new Uint8Array((await exportContent(await as(superAdmin), jobId)).bytes));
    const sheet = (name: string) => strFromU8(files[`tabellen/${name}.csv`] ?? new Uint8Array());
    const records = sheet('Zeiterfassung');
    expect(records).toContain(DAY);
    expect(records).toContain('FORGOTTEN_PAUSE');
    // Part 4: the column for an entry the reception phone kept offline.
    expect(records.split('\n')[0]).toMatch(/Offline erfasst|Captured offline/);
    expect(sheet('Zeitkorrekturen')).toContain(automatic.number);
    expect(sheet('Zeitkorrekturen')).toContain('SYSTEM_FORGOTTEN_PAUSE');
    // Search finds it by its number for who may decide it; the colleague finds nothing.
    await indexSearch();
    const found = await search(await as(director), { q: automatic.number });
    expect(found.items.map((i) => [i.id, i.kind, i.href])).toEqual([
      [automatic.id, 'time-correction', `/time/corrections/${automatic.id}`],
    ]);
    expect(await answer(search(await as(other.account), { q: automatic.number }).then((r) => expect(r.items).toEqual([])))).toMatch(
      /ok|PERMISSION_DENIED/,
    );
  });
});
