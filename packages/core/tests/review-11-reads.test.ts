// Review 11, probes of agent R, file "reads" (temporary; the lead reviewer reruns and removes them): readers and rights
// of the corrections. P11-20 (My Approvals and the time module's stage), P11-21 (EMP-05 and corrections without a
// record or shift), P11-22 (time.record.changed to a person denied the records), P11-23 (the day sheet's correction
// reasons), P11-24 and P11-25 (the records CSV, "shows"), P11-26 (the queue's people under a person filter).
// Each probe states the correct behaviour, so it fails where the defect exists, with a control next to it that passes;
// a "shows" probe asserts today's behaviour. One `[probe]` line each.
// Hotels YHA (live: P11-21 to P11-26), YHB (time in Test: P11-20), YHC (time switched off: P11-20's off variant).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  assignPin,
  buildAuthContext,
  clearGrantCache,
  clock,
  correctionDetail,
  correctionsOf,
  createDepartment,
  createEmployee,
  decideCorrection,
  disconnectDb,
  editRecord,
  getApproval,
  getEmployee,
  identify,
  linkAccount,
  listApprovals,
  myRecords,
  newId,
  publishWeeks,
  recordDay,
  recordsCsv,
  registerKioskDevice,
  requestCorrection,
  saveShift,
  setUnitDepartment,
  type ClockAction,
  type CorrectionInput,
} from '../src';
import { mayDecide } from '../src/platform/approvals/approvals.service';
import { berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const code = (error: unknown) => {
  if (error instanceof AppError) {
    const details = error.details?.map((d) => `${d.field}.${d.code}`).join(',');
    return (error.code === 'VALIDATION_ERROR' || error.code === 'INVALID_STATE') && details ? `${error.code}:${details}` : error.code;
  }
  const e = error as { name?: string; code?: string; message?: string };
  return `non-app-error: ${e.name} ${e.code ?? ''} ${(e.message ?? String(error)).replace(/\s+/g, ' ').slice(0, 240)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
const pool = ownerPool();

/** A Wednesday some weeks ahead, away from the month's edges (as time-approvals.test.ts). */
const DAY = (() => {
  const d = new Date(`${dayFromToday(49)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 2);
  if (d.getUTCDate() < 3) d.setUTCDate(d.getUTCDate() + 7);
  if (d.getUTCDate() > 26) d.setUTCDate(d.getUTCDate() - 7);
  return d.toISOString().slice(0, 10);
})();
const plus = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const MONTH = DAY.slice(0, 7);
const t = (hhmm: string, day = DAY) => berlinDayTime(day, hhmm);
const EVENING = t('20:00', plus(DAY, 1));
const at = async (userId: string, now = EVENING) => ({ ...(await as(userId)), now });

interface Hotel {
  id: string;
  front: string;
  phone: { id: string; unitId: string };
  director: string;
}
interface Person {
  employeeId: string;
  account: string;
  pin: string;
}
let superAdmin: string;
let functionId: string;
let department: string;
let counter = 0;
const hotels: Record<'A' | 'B' | 'C', Hotel> = {} as never;

async function makeHotel(code: string, stage: 'PRODUCTION' | 'TEST'): Promise<Hotel> {
  const id = await createUnit(code);
  const director = await createUser();
  await assignRole(director, 'LA', id);
  clearGrantCache();
  const sa = await as(superAdmin);
  const front = (await setUnitDepartment(sa, id, department, true)).inUnit?.unitDepartmentId as string;
  await moduleLive(id, stage === 'PRODUCTION' ? ['roster', 'time'] : ['roster'], superAdmin);
  // As time-presence.test.ts:103: the time module in Test.
  if (stage === 'TEST') await system((tx) => tx.unitModule.create({ data: { id: newId(), unitId: id, module: 'time', stage: 'TEST' } }));
  const phoneId = newId();
  await registerKioskDevice(sa, phoneId, { unitId: id, name: 'Rezeption', idleReturnSeconds: 20, displayLocale: 'de' });
  return { id, front, phone: { id: phoneId, unitId: id }, director };
}

async function person(firstName: string, hotel: Hotel): Promise<Person> {
  counter += 1;
  const sa = await as(superAdmin);
  const employee = await createEmployee(sa, newId(), {
    employeeNumber: `ZR11R-${tag}-${counter}`,
    firstName,
    lastName: `Lesen ${tag}`,
    email: `zr11r-${newId()}@example.test`,
    phone: '+49 331 555 1120',
    entryDate: dayFromToday(-100),
    unitId: hotel.id,
    unitDepartmentId: hotel.front,
    functionValueId: functionId,
  });
  const { pin } = await assignPin(sa, employee.id);
  const account = await createUser();
  await assignRole(account, 'EMP', hotel.id);
  await linkAccount(sa, employee.id, { version: (await getEmployee(sa, employee.id)).version, userId: account });
  clearGrantCache();
  return { employeeId: employee.id, account, pin };
}

const weekStart = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d;
};

async function shift(hotel: Hotel, employeeId: string, start: string, end: string, day = DAY) {
  const ctx = await as(hotel.director);
  await saveShift(ctx, newId(), { unitId: hotel.id, employeeId, shiftDate: day, startTime: start, endTime: end, endsNextDay: false });
  const weeks = await system((tx) => tx.rosterWeek.findMany({ where: { unitId: hotel.id, weekStart: weekStart(day) } }));
  await publishWeeks(ctx, newId(), { unitId: hotel.id, weeks: weeks.map((w) => ({ weekId: w.id, version: w.version })) });
}

async function press(p: Person, hotel: Hotel, action: ClockAction, hhmm: string, day = DAY) {
  const k = { deviceId: hotel.phone.id, unitId: hotel.id, now: t(hhmm, day) };
  return clock(k, newId(), { ticket: (await identify(k, p.pin)).ticket, action });
}

const current = async (employeeId: string) => {
  const rows = await system((tx) => tx.timeRecord.findMany({ where: { employeeId }, orderBy: { versionNo: 'desc' } }));
  return rows[0] as NonNullable<(typeof rows)[number]>;
};

/** A shift 08:00-16:00 and the presses WORK_START 08:00, PAUSE_START 12:00, WORK_END 16:00: an automatic correction. */
async function forgottenPause(p: Person, hotel: Hotel) {
  await shift(hotel, p.employeeId, '08:00', '16:00');
  await press(p, hotel, 'WORK_START', '08:00');
  await press(p, hotel, 'PAUSE_START', '12:00');
  await press(p, hotel, 'WORK_END', '16:00');
  return system((tx) => tx.correctionRequest.findFirst({ where: { employeeId: p.employeeId, origin: 'SYSTEM_FORGOTTEN_PAUSE' } }));
}

async function workedDay(p: Person, hotel: Hotel) {
  await shift(hotel, p.employeeId, '08:00', '16:00');
  await press(p, hotel, 'WORK_START', '08:00');
  await press(p, hotel, 'PAUSE_START', '12:00');
  await press(p, hotel, 'PAUSE_END', '12:30');
  await press(p, hotel, 'WORK_END', '16:00');
  return current(p.employeeId);
}

const ask = (p: Person, hotel: Hotel, input: Partial<CorrectionInput> & Pick<CorrectionInput, 'target'>, id = newId()) =>
  at(p.account).then((ctx) =>
    requestCorrection(ctx, id, { unitId: hotel.id, workDate: DAY, requestedValue: {}, reason: 'Vergessen', ...input } as CorrectionInput),
  );

const approvalOf = (entityId: string) =>
  system((tx) => tx.approvalRequest.findFirstOrThrow({ where: { entityType: 'CorrectionRequest', entityId } }));
const listed = async (userId: string) =>
  (await listApprovals(await at(userId), { source: 'time.correction', limit: 100 })).items.map((i) => i.entityId);
const countOf = async (userId: string) => (await listApprovals(await at(userId))).counts['time.correction'] ?? 0;

const jobsFor = (recordId: string, event: string) =>
  ownerQuery<{ data: unknown }>(
    pool,
    `SELECT data FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'recordId' = $1 AND data->>'event' = $2`,
    [recordId, event],
  );
/** The worker's part (as time-approvals.test.ts): writes the messages of the jobs asked for; answers who got one. */
async function fanOut(recordId: string, event: string) {
  const { runFanout } = await import('../src/platform/notifications/fanout.service');
  for (const job of await jobsFor(recordId, event)) await runFanout(job.data as Parameters<typeof runFanout>[0]);
  return (
    await ownerQuery<{ recipient_user_id: string }>(
      pool,
      `SELECT recipient_user_id FROM notifications WHERE entity_id = $1 AND event_type_key = $2`,
      [recordId, event],
    )
  ).map((r) => r.recipient_user_id);
}

async function override(userId: string, unitId: string, key: string, effect: 'GRANT' | 'DENY') {
  await system((tx) =>
    tx.permissionOverride.create({
      data: {
        id: newId(),
        userId,
        permissionKey: key,
        effect,
        recordScope: effect === 'GRANT' ? 'ALL' : null,
        scopeType: 'UNIT',
        scopeUnitId: unitId,
        reason: 'Review 11 probe',
        grantedById: superAdmin,
      } as never,
    }),
  );
  clearGrantCache();
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  department = (
    await createDepartment(await as(superAdmin), newId(), { code: `ZL${tag}`.toUpperCase().slice(0, 10), name: `Lesen ${tag}` })
  ).id;
  hotels.A = await makeHotel('YHA', 'PRODUCTION');
  hotels.B = await makeHotel('YHB', 'TEST');
  hotels.C = await makeHotel('YHC', 'PRODUCTION');
  clearGrantCache();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

// ── P11-20 ───────────────────────────────────────────────────────────────

describe("P11-20 My Approvals and the time module's stage", () => {
  let c: { id: string; version: number } | null = null;
  let approvalId = '';
  beforeAll(async () => {
    const p = await person('Tessa', hotels.B);
    const row = await forgottenPause(p, hotels.B);
    if (row) {
      c = { id: row.id, version: row.version };
      approvalId = (await approvalOf(row.id)).id;
    }
  });

  it('P11-20 time in Test: the hotel director does not list, count, open or get told of the correction', async () => {
    expect(c, 'setup: an automatic correction in the Test hotel').not.toBeNull();
    const B = hotels.B;
    const id = (c as { id: string }).id;
    const list = await listed(B.director);
    const count = await countOf(B.director);
    const opened = await answer(getApproval(await at(B.director), approvalId));
    const told = await fanOut(approvalId, 'approvals.requested');
    out(
      `P11-20 Test hotel: LA lists it=${list.includes(id)} count=${count} | getApproval(LA)=${opened} | ` +
        `approvals.requested told LA=${told.includes(B.director)} SA=${told.includes(superAdmin)}`,
    );
    expect(list).not.toContain(id);
    expect(count).toBe(0);
    expect(opened).toBe('NOT_FOUND');
    expect(told).not.toContain(B.director);
  });

  it('control: correctionDetail(LA) NOT_FOUND, decideCorrection(LA) MODULE_NOT_LIVE; the Super Admin sees it', async () => {
    expect(c).not.toBeNull();
    const B = hotels.B;
    const { id, version } = c as { id: string; version: number };
    const detail = await answer(correctionDetail(await at(B.director), id));
    const decide = await answer(decideCorrection(await at(B.director), id, { outcome: 'REJECT', reason: 'Probe', version }));
    const saDetail = await answer(correctionDetail(await at(superAdmin), id));
    const saList = await listed(superAdmin);
    out(
      `P11-20 control correctionDetail(LA)=${detail} decideCorrection(LA)=${decide} | SA correctionDetail=${saDetail} lists=${saList.includes(id)}`,
    );
    expect(detail).toBe('NOT_FOUND');
    expect(decide).toBe('MODULE_NOT_LIVE');
    expect(saDetail).toBe('ok');
    expect(saList).toContain(id);
  });

  it('P11-20 off variant: in a hotel whose time module is off, may.decide and mayDecide are false', async () => {
    const C = hotels.C;
    const p = await person('Otto', C);
    const row = await forgottenPause(p, C);
    expect(row, 'setup: an automatic correction').not.toBeNull();
    const r = row as NonNullable<typeof row>;
    await system((tx) =>
      tx.unitModule.updateMany({ where: { unitId: C.id, module: 'time' }, data: { stage: 'OFF', stageSince: new Date() } }),
    );
    clearGrantCache();
    const ctx = await at(C.director);
    const approval = await approvalOf(r.id);
    const detail = await getApproval(ctx, approval.id).then(
      (d) => `may.decide=${d.may.decide}`,
      (e: unknown) => code(e),
    );
    const fn = mayDecide(ctx, 'time.correction', approval);
    const queue = await correctionDetail(ctx, r.id).then(
      (d) => `mayDecide=${d.correction.mayDecide}`,
      (e: unknown) => code(e),
    );
    const decide = await answer(decideCorrection(ctx, r.id, { outcome: 'REJECT', reason: 'Probe', version: r.version }));
    out(`P11-20 off: getApproval(LA) ${detail} | mayDecide()=${fn} | correctionDetail(LA) ${queue} | decideCorrection(LA)=${decide}`);
    expect(decide).toBe('MODULE_DISABLED');
    expect(detail).toBe('may.decide=false');
    expect(queue).toBe('mayDecide=false');
  });
});

// ── P11-21 ───────────────────────────────────────────────────────────────

const listedInMyRecords = async (p: Person, correctionId: string) =>
  (await myRecords(await at(p.account), MONTH)).days.some((d) => d.corrections.some((c) => c.id === correctionId));

describe('P11-21 EMP-05 and open corrections with no record or shift', () => {
  // KNOWN-ISSUE: F-20 (review 11): EMP-05 does not show some open corrections
  it.fails('P11-21 (a) a missing day asked on a day with no shift is in myRecords', async () => {
    const A = hotels.A;
    const p = await person('Mira', A);
    const made = await ask(p, A, {
      target: 'MISSING_RECORD',
      requestedValue: { startAt: t('09:00').toISOString(), endAt: t('17:00').toISOString(), pauses: [] },
    });
    const seen = await listedInMyRecords(p, made.id);
    out(`P11-21 (a) MISSING_RECORD on a day without a shift: state=${made.state} | in myRecords=${seen}`);
    expect(seen).toBe(true);
  });

  // KNOWN-ISSUE: F-20 (review 11): EMP-05 does not show some open corrections
  it.fails('P11-21 (c) an automatic correction of a record the director removed: listed or closed, not completable', async () => {
    const A = hotels.A;
    const p = await person('Rolf', A);
    const row = await forgottenPause(p, A);
    expect(row, 'setup: an automatic correction').not.toBeNull();
    const r = row as NonNullable<typeof row>;
    const record = await current(p.employeeId);
    const removed = await answer(
      editRecord(await at(A.director), record.recordKey, {
        unitId: A.id,
        changes: { remove: true },
        cause: 'ADMIN',
        reason: 'Probe: doppelt',
        version: record.versionNo,
      }),
    );
    const after = await system((tx) => tx.correctionRequest.findUniqueOrThrow({ where: { id: r.id } }));
    const seen = await listedInMyRecords(p, r.id);
    const detail = await correctionDetail(await at(p.account), r.id);
    out(
      `P11-21 (c) editRecord(remove)=${removed} | the automatic correction now ${after.state} | in myRecords=${seen} | ` +
        `correctionDetail(p).mayComplete=${detail.mayComplete} record=${detail.record ? 'shown' : 'null'}`,
    );
    expect(removed).toBe('ok');
    expect(seen || after.state !== 'PENDING').toBe(true);
    expect(detail.mayComplete).toBe(false);
  });

  it("control: a request on a worked day's record is in myRecords", async () => {
    const A = hotels.A;
    const p = await person('Kai', A);
    const record = await workedDay(p, A);
    const made = await ask(p, A, { recordKey: record.recordKey, target: 'WORK_END', requestedValue: { at: t('16:10').toISOString() } });
    const seen = await listedInMyRecords(p, made.id);
    out(`P11-21 control WORK_END request on a record: in myRecords=${seen}`);
    expect(seen).toBe(true);
  });
});

// ── P11-22 ───────────────────────────────────────────────────────────────

describe('P11-22 time.record.changed to a person denied time.records_view', () => {
  const editEnd = async (A: Hotel, p: Person) => {
    const record = await current(p.employeeId);
    await editRecord(await at(A.director), record.recordKey, {
      unitId: A.id,
      changes: { endAt: t('16:30').toISOString() },
      cause: 'ADMIN',
      reason: 'Übergabe',
      version: record.versionNo,
    });
    return fanOut(record.recordKey, 'time.record.changed');
  };

  it('P11-22 with a DENY of time.records_view, the director changing the record does not tell the person', async () => {
    const A = hotels.A;
    const p = await person('Dina', A);
    await workedDay(p, A);
    await override(p.account, A.id, 'time.records_view', 'DENY');
    const own = await myRecords(await at(p.account), MONTH);
    const told = await editEnd(A, p);
    out(
      `P11-22 DENY records_view: myRecords days=${own.days.length} hotels=${own.hotels.length} | time.record.changed told p=${told.includes(p.account)}`,
    );
    expect(own.days).toHaveLength(0);
    expect(told).not.toContain(p.account);
  });

  it('control: without the deny the person is told', async () => {
    const A = hotels.A;
    const p = await person('Dirk', A);
    await workedDay(p, A);
    const told = await editEnd(A, p);
    out(`P11-22 control time.record.changed told p=${told.includes(p.account)}`);
    expect(told).toContain(p.account);
  });
});

// ── P11-23 ───────────────────────────────────────────────────────────────

describe("P11-23 the day sheet and a reader who cannot open the record's corrections", () => {
  let reader = '';
  let recordKey = '';
  let correctionId = '';
  beforeAll(async () => {
    const A = hotels.A;
    const p = await person('Selma', A);
    const record = await workedDay(p, A);
    recordKey = record.recordKey;
    correctionId = (
      await ask(p, A, {
        recordKey,
        target: 'WORK_END',
        requestedValue: { at: t('16:10').toISOString() },
        reason: 'Arzttermin, privat',
      })
    ).id;
    reader = await createUser();
    await assignRole(reader, 'EMP', A.id);
    await override(reader, A.id, 'time.records_view', 'GRANT');
  });

  it("P11-23 recordDay gives no correction's reason to a reader for whom correctionDetail is NOT_FOUND", async () => {
    const day = await recordDay(await at(reader), recordKey);
    const detail = await answer(correctionDetail(await at(reader), correctionId));
    const reasons = day.corrections.map((c) => c.reason);
    out(
      `P11-23 reader with time.records_view ALL only: recordDay corrections=${day.corrections.length} reasons=${JSON.stringify(reasons)} | correctionDetail=${detail}`,
    );
    expect(detail).toBe('NOT_FOUND');
    expect(reasons.filter((r) => r !== null)).toEqual([]);
  });

  it('control: the director opens the correction; the reader does not', async () => {
    const A = hotels.A;
    const director = await answer(correctionDetail(await at(A.director), correctionId));
    const readerAnswer = await answer(correctionDetail(await at(reader), correctionId));
    out(`P11-23 control correctionDetail director=${director} reader=${readerAnswer}`);
    expect(director).toBe('ok');
    expect(readerAnswer).toBe('NOT_FOUND');
  });
});

// ── P11-24, P11-25 (shows) ───────────────────────────────────────────────

describe('P11-24, P11-25 shows: the records CSV', () => {
  let p: Person;
  beforeAll(async () => {
    p = await person('Clara', hotels.A);
    await forgottenPause(p, hotels.A);
  });

  it('P11-24 shows: status and marks are raw codes, the file name is German in both languages', async () => {
    const A = hotels.A;
    const ctx = await at(A.director);
    const lines: string[] = [];
    const names: string[] = [];
    for (const lang of ['de', 'en'] as const) {
      const csv = await recordsCsv(ctx, A.id, MONTH, { employeeId: p.employeeId }, lang);
      const text = csv.body.toString('utf8').replace(/^\uFEFF/, '');
      const rows = text.split(/\r?\n/).filter(Boolean);
      names.push(csv.filename);
      lines.push(`${lang}: ${csv.filename} | ${rows[0]} | ${rows[1]}`);
    }
    out(`P11-24 ${lines.join(' || ')}`);
    expect(names).toEqual([`zeiterfassung-${MONTH}.csv`, `zeiterfassung-${MONTH}.csv`]);
    expect(lines.join('\n')).toMatch(/CORRECTION_OPEN/);
    expect(lines.join('\n')).toMatch(/FORGOTTEN_PAUSE/);
  });

  // Restated (review 11 F-26, decision 7): the download now writes one audit row and one access-log row.
  it('P11-25 the CSV writes one audit row and one access-log row', async () => {
    const A = hotels.A;
    const counts = () =>
      system(async (tx) => ({
        audit: await tx.auditEntry.count({ where: { actorUserId: A.director } }),
        access: await tx.sensitiveAccess.count({ where: { userId: A.director } }),
      }));
    const before = await counts();
    await recordsCsv(await at(A.director), A.id, MONTH, {}, 'de');
    const after = await counts();
    out(`P11-25 director's audit rows ${before.audit} -> ${after.audit}, access-log rows ${before.access} -> ${after.access}`);
    expect(after).toEqual({ audit: before.audit + 1, access: before.access + 1 });
  });
});

// ── P11-26 ───────────────────────────────────────────────────────────────

describe('P11-26 the hotel queue filtered by a person still lists the other people', () => {
  let a: Person;
  let b: Person;
  beforeAll(async () => {
    const A = hotels.A;
    a = await person('Anke', A);
    b = await person('Bodo', A);
    for (const q of [a, b]) {
      const record = await workedDay(q, A);
      await ask(q, A, { recordKey: record.recordKey, target: 'WORK_END', requestedValue: { at: t('16:10').toISOString() } });
    }
  });

  it('P11-26 correctionsOf with employeeId=a: people still names b, who has an open request', async () => {
    const view = await correctionsOf(await at(hotels.A.director), hotels.A.id, MONTH, { employeeId: a.employeeId });
    const people = view.people.map((x) => x.employeeId);
    out(
      `P11-26 filter a: rows=${view.rows.length} people has a=${people.includes(a.employeeId)} b=${people.includes(b.employeeId)} (${people.length})`,
    );
    expect(people).toContain(a.employeeId);
    expect(people).toContain(b.employeeId);
  });

  it('control: without the filter both are in people', async () => {
    const view = await correctionsOf(await at(hotels.A.director), hotels.A.id, MONTH);
    const people = view.people.map((x) => x.employeeId);
    out(`P11-26 control no filter: people has a=${people.includes(a.employeeId)} b=${people.includes(b.employeeId)}`);
    expect(people).toEqual(expect.arrayContaining([a.employeeId, b.employeeId]));
  });
});
