// Build step 6, part 4, slice 4b-2 (docs/plans/time-clock-part4.md, T-26 with review 11 P4-1 to P4-6): the reception
// phone sends the presses it kept offline. Each test names its rule. Times are some minutes or hours before now.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AppError,
  assignPin,
  buildAuthContext,
  clearGrantCache,
  clock,
  completeCorrection,
  correctionDetail,
  createDepartment,
  createEmployee,
  deactivateNow,
  decideCorrection,
  disconnectDb,
  editRecord,
  getEmployee,
  identify,
  listKioskDevices,
  liveBoardOf,
  myRecords,
  newId,
  recordsCsv,
  recordsOf,
  registerKioskDevice,
  reviewSyncBatch,
  revokeKioskDevice,
  setUnitDepartment,
  syncBatchesToReview,
  syncOffline,
  type ClockAction,
  type KioskContext,
  type SyncEventInput,
} from '../src';
import { berlinDate, berlinDayTime } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { assignRole, atTheSameMoment, createUnit, createUser, dayFromToday, functionValues, moduleLive, system } from './helpers';

const code = (error: unknown) => {
  if (!(error instanceof AppError)) return `non-app-error: ${String(error).slice(0, 200)}`;
  const detail = error.details?.[0];
  return detail && error.code === 'VALIDATION_ERROR' ? `${error.code}:${detail.field}.${detail.code}` : error.code;
};
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const tag = Date.now().toString(36).slice(-5);
const as = (userId: string) => buildAuthContext(userId);
const MINUTE = 60_000;
const NOW = new Date();
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE);
let unitA: string;
let unitB: string;
let superAdmin: string;
let functionId: string;
let departmentId: string;
const departments = new Map<string, string>();
let counter = 0;
let phone: { id: string; unitId: string };

const kiosk = (device = phone, now = NOW): KioskContext => ({ deviceId: device.id, unitId: device.unitId, now });

async function newPhone(name: string, unitId = unitA) {
  const id = newId();
  await registerKioskDevice(await as(superAdmin), id, { unitId, name, idleReturnSeconds: 20, displayLocale: 'de' });
  return { id, unitId };
}

async function departmentIn(unitId: string): Promise<string> {
  if (!departments.has(unitId)) {
    const made = await setUnitDepartment(await as(superAdmin), unitId, departmentId, true);
    departments.set(unitId, made.inUnit?.unitDepartmentId as string);
  }
  return departments.get(unitId) as string;
}

/** A person of hotel A (and B), with a PIN; `pinId` is the one the offline list names. */
async function person(firstName: string, alsoB = false) {
  counter += 1;
  const employee = await createEmployee(await as(superAdmin), newId(), {
    employeeNumber: `SY-${tag}-${counter}`,
    firstName,
    lastName: `Sync ${tag}`,
    email: `sy-${newId()}@example.test`,
    phone: '+49 331 555 7373',
    entryDate: dayFromToday(-30),
    unitId: unitA,
    unitDepartmentId: await departmentIn(unitA),
    functionValueId: functionId,
  });
  if (alsoB) {
    const dep = await departmentIn(unitB);
    await system((tx) =>
      tx.employeeUnit.create({
        data: {
          id: newId(),
          employeeId: employee.id,
          unitId: unitB,
          unitDepartmentId: dep,
          functionValueId: functionId,
          effectiveFrom: new Date(`${dayFromToday(-30)}T00:00:00Z`),
          isHome: false,
        },
      }),
    );
  }
  const { pin } = await assignPin(await as(superAdmin), employee.id);
  const pinId = (await system((tx) => tx.kioskPin.findFirstOrThrow({ where: { employeeId: employee.id, revokedAt: null } }))).id;
  return { employeeId: employee.id, pin, pinId };
}

const ev = (p: { employeeId: string; pinId: string }, action: ClockAction, at: Date): SyncEventInput => ({
  clientEventId: newId(),
  employeeId: p.employeeId,
  pinId: p.pinId,
  action,
  deviceRecordedAt: at,
});

const outcomes = (result: { events: { outcome: string; code: string | null }[] }) =>
  result.events.map((e) => (e.outcome === 'APPLIED' ? 'APPLIED' : `CONFLICT:${e.code}`));

async function press(pin: string, action: ClockAction, now: Date, device = phone) {
  const seen = await identify(kiosk(device, now), pin);
  return clock(kiosk(device, now), newId(), { ticket: seen.ticket, action });
}

const currentOf = async (employeeId: string, unitId = unitA) =>
  system(async (tx) => {
    const rows = await tx.timeRecord.findMany({
      where: { employeeId, unitId },
      orderBy: [{ versionNo: 'desc' }, { createdAt: 'desc' }],
      include: { pauses: true },
    });
    return rows[0] ?? null;
  });
const correctionsOf = (employeeId: string) =>
  system((tx) => tx.correctionRequest.findMany({ where: { employeeId }, orderBy: { createdAt: 'asc' } }));

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('SYA');
  unitB = await createUnit('SYB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  for (const unit of [unitA, unitB]) await moduleLive(unit, ['roster', 'time'], superAdmin);
  departmentId = (
    await createDepartment(await as(superAdmin), newId(), { code: `SY${tag}`.toUpperCase().slice(0, 10), name: `Sync ${tag}` })
  ).id;
  phone = await newPhone('Rezeption');
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('T-26: the buffer applied', () => {
  it('in order, at the press moment with the skew taken out; the record and events marked; the same batch twice is one (P4-1, P4-6)', async () => {
    const anna = await person('Anna');
    const batchId = newId();
    // The phone's clock is one minute behind.
    const behind = (d: Date) => new Date(d.getTime() - MINUTE);
    const events = [
      ev(anna, 'WORK_START', behind(ago(180))),
      ev(anna, 'PAUSE_START', behind(ago(120))),
      ev(anna, 'PAUSE_END', behind(ago(90))),
      ev(anna, 'WORK_END', behind(ago(60))),
    ];
    const input = { sentAt: behind(NOW), events };
    const result = await syncOffline(kiosk(), batchId, input);
    expect(result.skewSeconds).toBe(60);
    expect(outcomes(result)).toEqual(['APPLIED', 'APPLIED', 'APPLIED', 'APPLIED']);
    const record = await currentOf(anna.employeeId);
    expect(record).toMatchObject({
      startAt: ago(180),
      endAt: ago(60),
      capturedOffline: true,
      versionReason: 'OFFLINE_SYNC',
      startSource: 'KIOSK',
    });
    expect(record?.pauses).toHaveLength(1);
    const clockEvents = await system((tx) => tx.clockEvent.findMany({ where: { syncBatchId: batchId }, orderBy: { occurredAt: 'asc' } }));
    expect(clockEvents).toHaveLength(4);
    expect(clockEvents[0]).toMatchObject({
      capturedOffline: true,
      pinVerifiedOffline: true,
      clockSkewSeconds: 60,
      deviceRecordedAt: behind(ago(180)),
      occurredAt: ago(180),
      receivedAt: NOW,
      processing: 'APPLIED',
    });
    expect(await system((tx) => tx.kioskSyncBatch.findUniqueOrThrow({ where: { id: batchId } }))).toMatchObject({
      appliedCount: 4,
      conflictCount: 0,
      skewSeconds: 60,
      kioskDeviceId: phone.id,
    });
    const [view] = (await listKioskDevices(await as(superAdmin), unitA)).filter((d) => d.id === phone.id);
    expect(view?.lastSyncedAt).toEqual(NOW);
    // X-19: sent again, the same answers, nothing written twice.
    const again = await syncOffline(kiosk(phone, new Date(NOW.getTime() + MINUTE)), batchId, input);
    expect(outcomes(again)).toEqual(outcomes(result));
    expect(await system((tx) => tx.clockEvent.count({ where: { syncBatchId: batchId } }))).toBe(4);
    expect((await system((tx) => tx.kioskSyncBatch.findUniqueOrThrow({ where: { id: batchId } }))).appliedCount).toBe(4);
  });

  it('two sendings of the same batch at the same moment apply each press once', async () => {
    const ben = await person('Ben');
    const batchId = newId();
    const input = { sentAt: NOW, events: [ev(ben, 'WORK_START', ago(50)), ev(ben, 'WORK_END', ago(40))] };
    const [a, b] = await atTheSameMoment(
      (tx) => tx.$queryRaw`SELECT 1 AS locked FROM employees WHERE id = ${ben.employeeId}::uuid FOR NO KEY UPDATE`,
      [() => syncOffline(kiosk(), batchId, input), () => syncOffline(kiosk(), batchId, input)],
    );
    expect(outcomes(a as never)).toEqual(['APPLIED', 'APPLIED']);
    expect(outcomes(b as never)).toEqual(['APPLIED', 'APPLIED']);
    expect(await system((tx) => tx.clockEvent.count({ where: { syncBatchId: batchId } }))).toBe(2);
    expect(await system((tx) => tx.timeRecord.count({ where: { employeeId: ben.employeeId } }))).toBe(2);
  });

  it('refuses a sending out of order, too long, or from a revoked phone', async () => {
    const cleo = await person('Cleo');
    const twisted = { sentAt: NOW, events: [ev(cleo, 'WORK_END', ago(10)), ev(cleo, 'WORK_START', ago(20))] };
    expect(await answer(syncOffline(kiosk(), newId(), twisted))).toBe('VALIDATION_ERROR:events.order');
    expect(await answer(syncOffline(kiosk(), newId(), { sentAt: NOW, events: [] }))).toBe('VALIDATION_ERROR:events.count');
    const late = { sentAt: ago(5), events: [ev(cleo, 'WORK_START', ago(1))] };
    expect(await answer(syncOffline(kiosk(), newId(), late))).toBe('VALIDATION_ERROR:events.order');
    const gone = await newPhone('Widerrufen');
    const [view] = (await listKioskDevices(await as(superAdmin), unitA)).filter((d) => d.id === gone.id);
    await revokeKioskDevice(await as(superAdmin), gone.id, { version: view?.version ?? 0 });
    expect(await answer(syncOffline(kiosk(gone), newId(), { sentAt: NOW, events: [ev(cleo, 'WORK_START', ago(5))] }))).toBe(
      'DEVICE_NOT_REGISTERED',
    );
  });
});

describe('T-26: conflicts', () => {
  it("a refused night session keeps one missing day, the start's, past midnight (4c-4)", async () => {
    const nina = await person('Nina');
    // The phone sends at noon yesterday what it kept from 22:30 the evening before to 00:30: both too old or after it.
    const evening = dayFromToday(-2);
    const night = dayFromToday(-1);
    const start = berlinDayTime(evening, '22:30');
    const end = berlinDayTime(night, '00:30');
    const sentAt = berlinDayTime(night, '12:00');
    const sent = { sentAt, events: [ev(nina, 'WORK_START', start), ev(nina, 'WORK_END', end)] };
    const result = await syncOffline(kiosk(phone, sentAt), newId(), sent);
    expect(outcomes(result)).toEqual(['CONFLICT:too_old', 'CONFLICT:after_conflict']);
    const corrections = await correctionsOf(nina.employeeId);
    expect(corrections).toHaveLength(1);
    expect(corrections[0]).toMatchObject({
      target: 'MISSING_RECORD',
      requestedValue: { startAt: start.toISOString(), endAt: end.toISOString(), pauses: [] },
    });
    expect(berlinDate(corrections[0]?.workDate as Date)).toBe(evening);
  });

  it('an event too old blocks the person’s later ones; the missing day opens one correction, approvable as asked (P4-4)', async () => {
    const dora = await person('Dora');
    const events = [ev(dora, 'WORK_START', ago(13 * 60)), ev(dora, 'WORK_END', ago(12 * 60 - 30))];
    const result = await syncOffline(kiosk(), newId(), { sentAt: NOW, events });
    expect(outcomes(result)).toEqual(['CONFLICT:too_old', 'CONFLICT:after_conflict']);
    expect(await currentOf(dora.employeeId)).toBeNull();
    const [c, ...more] = await correctionsOf(dora.employeeId);
    expect(more).toHaveLength(0);
    expect(c).toMatchObject({
      origin: 'SYSTEM_OFFLINE_CONFLICT',
      target: 'MISSING_RECORD',
      recordKey: null,
      state: 'PENDING',
      requestedValue: { startAt: ago(13 * 60).toISOString(), endAt: ago(12 * 60 - 30).toISOString(), pauses: [] },
    });
    expect(await system((tx) => tx.approvalRequest.count({ where: { entityId: c?.id } }))).toBe(1);
    const decided = await decideCorrection(await as(superAdmin), c?.id as string, {
      outcome: 'APPROVE',
      cause: 'TECHNICAL',
      version: c?.version as number,
    });
    expect(decided.correction.state).toBe('APPROVED');
    const record = await currentOf(dora.employeeId);
    expect(record).toMatchObject({ startAt: ago(13 * 60), endAt: ago(12 * 60 - 30), capturedOffline: false });
  });

  it('a clock off by more than the limit; two people in one batch, one in conflict', async () => {
    const emil = await person('Emil');
    const frieda = await person('Frieda');
    const skewed = await syncOffline(kiosk(), newId(), {
      sentAt: new Date(NOW.getTime() - 10 * MINUTE),
      events: [ev(emil, 'WORK_START', ago(30))],
    });
    expect(outcomes(skewed)).toEqual(['CONFLICT:clock_skew']);
    // Frieda's PIN was replaced while the phone was offline (P4-3); Emil goes through.
    await assignPin(await as(superAdmin), frieda.employeeId);
    const both = await syncOffline(kiosk(), newId(), {
      sentAt: NOW,
      events: [ev(frieda, 'WORK_START', ago(25)), ev(emil, 'WORK_START', ago(24)), ev(frieda, 'WORK_END', ago(5))],
    });
    expect(outcomes(both)).toEqual(['CONFLICT:PIN_NOT_RECOGNISED', 'APPLIED', 'CONFLICT:after_conflict']);
    expect((await currentOf(emil.employeeId))?.startAt).toEqual(ago(24));
    expect((await correctionsOf(frieda.employeeId)).map((c) => c.target)).toEqual(['MISSING_RECORD']);
    await press(emil.pin, 'WORK_END', ago(1));
  });

  it('a person deactivated meanwhile, or a hotel whose time module was switched off', async () => {
    const gustav = await person('Gustav');
    const detail = await getEmployee(await as(superAdmin), gustav.employeeId);
    await deactivateNow(await as(superAdmin), gustav.employeeId, { version: detail.version, reason: 'Test T-26' });
    const gone = await syncOffline(kiosk(), newId(), { sentAt: NOW, events: [ev(gustav, 'WORK_START', ago(20))] });
    expect(outcomes(gone)).toEqual(['CONFLICT:PIN_NOT_RECOGNISED']);

    const unitC = await createUnit('SYC');
    await moduleLive(unitC, ['roster', 'time'], superAdmin);
    clearGrantCache();
    const phoneC = await newPhone('Modul aus', unitC);
    const hanna = await person('Hanna');
    await system((tx) => tx.unitModule.updateMany({ where: { unitId: unitC, module: 'time' }, data: { stage: 'OFF' } }));
    const off = await syncOffline(kiosk(phoneC), newId(), { sentAt: NOW, events: [ev(hanna, 'WORK_START', ago(20))] });
    expect(outcomes(off)).toEqual(['CONFLICT:MODULE_DISABLED']);
  });

  it('a state refused opens a correction of the entry; it needs no completion; a second conflict on it joins (P4-4, P4-5)', async () => {
    const ida = await person('Ida');
    await press(ida.pin, 'WORK_START', ago(30));
    const result = await syncOffline(kiosk(), newId(), { sentAt: NOW, events: [ev(ida, 'WORK_START', ago(20))] });
    expect(outcomes(result)).toEqual(['CONFLICT:ALREADY_IN_SERVICE']);
    const record = await currentOf(ida.employeeId);
    const [c] = await correctionsOf(ida.employeeId);
    expect(c).toMatchObject({
      target: 'WORK_START',
      recordKey: record?.recordKey,
      originalValue: { at: ago(30).toISOString() },
      requestedValue: { at: ago(20).toISOString() },
    });
    // Another sending with the same refused entry joins the open request, in its history.
    const second = await syncOffline(kiosk(), newId(), { sentAt: NOW, events: [ev(ida, 'WORK_START', ago(15))] });
    expect(outcomes(second)).toEqual(['CONFLICT:ALREADY_IN_SERVICE']);
    expect(await correctionsOf(ida.employeeId)).toHaveLength(1);
    const joined = await system((tx) =>
      tx.auditEntry.findMany({ where: { entityType: 'CorrectionRequest', entityId: c?.id, action: 'UPDATE' } }),
    );
    expect(joined.map((j) => j.changes)).toEqual([[{ field: 'offlineCapture', old: null, new: { at: ago(15).toISOString() } }]]);
    // Not completed by the person: it carries the phone's time already.
    const idaUser = await createUser();
    await system((tx) => tx.user.update({ where: { id: idaUser }, data: { employeeId: ida.employeeId } }));
    await assignRole(idaUser, 'EMP', unitA);
    clearGrantCache();
    expect(
      await answer(
        completeCorrection(await as(idaUser), c?.id as string, { requestedValue: { at: ago(25).toISOString() }, reason: 'x', version: 1 }),
      ),
    ).toBe('INVALID_STATE');
    // 4d-2: nor asked to (EMP-07 offers no "Nachtragen", EMP-05 no "Bitte nachtragen"); the decider sees the phone's
    // joined time beside what was asked (ADM-10).
    const seen = await correctionDetail(await as(idaUser), c?.id as string);
    expect(seen.mayComplete).toBe(false);
    expect(seen.offlineCaptures).toEqual([{ value: { at: ago(15).toISOString() }, receivedAt: expect.any(Date) as Date }]);
    const day = (await myRecords(await as(idaUser), berlinDate(ago(30)).slice(0, 7))).days.find((d) => d.recordKey === record?.recordKey);
    expect(day?.corrections.map((x) => x.toComplete)).toEqual([false]);
    expect((await correctionDetail(await as(superAdmin), c?.id as string)).offlineCaptures).toHaveLength(1);
    const decided = await decideCorrection(await as(superAdmin), c?.id as string, {
      outcome: 'APPROVE',
      cause: 'TECHNICAL',
      version: c?.version as number,
    });
    expect(decided.correction.state).toBe('APPROVED');
    expect((await currentOf(ida.employeeId))?.startAt).toEqual(ago(20));
    await press(ida.pin, 'WORK_END', ago(1));
  });

  it('a missing-day conflict joins the open missing-day request (P4-5)', async () => {
    const jan = await person('Jan');
    const old = jan.pinId;
    await assignPin(await as(superAdmin), jan.employeeId);
    const stale = { ...jan, pinId: old };
    await syncOffline(kiosk(), newId(), { sentAt: NOW, events: [ev(stale, 'WORK_START', ago(40))] });
    await syncOffline(kiosk(), newId(), { sentAt: NOW, events: [ev(stale, 'WORK_END', ago(10))] });
    const all = await correctionsOf(jan.employeeId);
    expect(all.map((c) => c.target)).toEqual(['MISSING_RECORD']);
  });
});

describe('T-26: a press in the past against the record (P4-2), captured offline (P4-1)', () => {
  it('a press before the session’s last entry, or a start overlapping another hotel’s record, is a conflict', async () => {
    const kai = await person('Kai', true);
    await press(kai.pin, 'WORK_START', ago(30));
    await press(kai.pin, 'PAUSE_START', ago(10));
    const early = await syncOffline(kiosk(), newId(), { sentAt: NOW, events: [ev(kai, 'PAUSE_END', ago(20))] });
    expect(outcomes(early)).toEqual(['CONFLICT:time.before_last_entry']);
    await press(kai.pin, 'PAUSE_END', ago(5));
    await press(kai.pin, 'WORK_END', ago(4));
    // A record in hotel B from 3 to 2 hours ago; an offline start in A within it.
    const start = ago(180);
    await editRecord(await as(superAdmin), newId(), {
      unitId: unitB,
      employeeId: kai.employeeId,
      workDate: berlinDate(start),
      changes: { startAt: start.toISOString(), endAt: ago(120).toISOString() },
      cause: 'ADMIN',
      reason: 'Test R-5',
    });
    const overlap = await syncOffline(kiosk(), newId(), { sentAt: NOW, events: [ev(kai, 'WORK_START', ago(150))] });
    expect(outcomes(overlap)).toEqual(['CONFLICT:time.overlap']);
  });

  it('ADM-07 marks an open session with an entry kept offline (4d-2)', async () => {
    const lea = await person('Lea');
    await syncOffline(kiosk(), newId(), { sentAt: NOW, events: [ev(lea, 'WORK_START', ago(25))] });
    const otto = await person('Otto');
    await press(otto.pin, 'WORK_START', ago(20));
    const rows = (await liveBoardOf(await as(superAdmin), unitA)).rows;
    expect(rows.find((r) => r.employeeId === lea.employeeId)?.capturedOffline).toBe(true);
    expect(rows.find((r) => r.employeeId === otto.employeeId)?.capturedOffline).toBe(false);
    await press(lea.pin, 'WORK_END', ago(1));
    await press(otto.pin, 'WORK_END', ago(1));
  });

  it("X-18: who directs hotel A and works in hotel B sees A's sendings only; no read gives a PIN's check value (4e)", async () => {
    const phoneB = await newPhone('Rezeption B', unitB);
    const kai = await person('Kai', true);
    const batchB = newId();
    await syncOffline(kiosk(phoneB), batchB, { sentAt: NOW, events: [ev(kai, 'WORK_START', ago(50)), ev(kai, 'WORK_END', ago(45))] });
    const batchA = newId();
    await syncOffline(kiosk(), batchA, { sentAt: NOW, events: [ev(kai, 'WORK_START', ago(40)), ev(kai, 'WORK_END', ago(35))] });
    const reader = await createUser();
    await assignRole(reader, 'LA', unitA);
    await assignRole(reader, 'EMP', unitB);
    clearGrantCache();
    const ctx = await as(reader);
    const inA = await syncBatchesToReview(ctx, unitA);
    expect(inA.batches.map((x) => x.id)).toContain(batchA);
    expect(await answer(syncBatchesToReview(ctx, unitB))).toMatch(/PERMISSION_DENIED|UNIT_OUT_OF_SCOPE/);
    expect(await answer(reviewSyncBatch(ctx, batchB, { version: 1 }))).toMatch(/PERMISSION_DENIED|NOT_FOUND/);
    // The check values are derived secrets: only the phone's own list carries them.
    expect(JSON.stringify([inA, await listKioskDevices(ctx, unitA)])).not.toMatch(/verifier/i);
  });

  it('a correction that replaces the offline entry clears the mark', async () => {
    const lena = await person('Lena');
    await syncOffline(kiosk(), newId(), { sentAt: NOW, events: [ev(lena, 'WORK_START', ago(40))] });
    await press(lena.pin, 'WORK_END', ago(10));
    const record = await currentOf(lena.employeeId);
    expect(record).toMatchObject({ capturedOffline: true, versionReason: 'CLOCK_EVENT', endSource: 'KIOSK' });
    await editRecord(await as(superAdmin), record?.recordKey as string, {
      unitId: unitA,
      changes: { startAt: ago(45).toISOString() },
      cause: 'ADMIN',
      reason: 'Test P4-1',
      version: record?.versionNo,
    });
    expect(await currentOf(lena.employeeId)).toMatchObject({ capturedOffline: false, startSource: 'ADMIN' });
  });
});

describe('T-43: the review of a sending (D-6)', () => {
  it('ADM-07 and ADM-08 list the sending with its presses until it is marked reviewed, once, with the version', async () => {
    const mia = await person('Mia');
    const batchId = newId();
    await syncOffline(kiosk(), batchId, { sentAt: NOW, events: [ev(mia, 'WORK_START', ago(70)), ev(mia, 'WORK_END', ago(65))] });
    const sa = await as(superAdmin);
    const listed = await syncBatchesToReview(sa, unitA);
    expect(listed.mayReview).toBe(true);
    const batch = listed.batches.find((b) => b.id === batchId);
    expect(batch).toMatchObject({ deviceId: phone.id, deviceName: 'Rezeption', appliedCount: 2, conflictCount: 0, skewSeconds: 0 });
    expect(batch?.presses.map((p) => [p.action, p.at])).toEqual([
      ['WORK_START', ago(70)],
      ['WORK_END', ago(65)],
    ]);
    // ADM-08: the mark, "Prüfen" until reviewed, the tile and the CSV column.
    const month = berlinDate(ago(70)).slice(0, 7);
    const view = await recordsOf(sa, unitA, month, { employeeId: mia.employeeId });
    const row = view.days.find((d) => d.employeeId === mia.employeeId);
    expect(row?.marks).toContain('OFFLINE');
    expect(row?.offlineReview).toEqual({ batchId, syncedAt: NOW });
    expect(view.offlineCaptured).toBe(1);
    const csv = (await recordsCsv(sa, unitA, month, { employeeId: mia.employeeId })).body.toString('utf8');
    expect(csv.split('\r\n')[0]).toContain('Offline erfasst');
    expect(csv).toContain('"ja"');
    // Who may only read the records may not mark it; an employee sees no hotel's sendings.
    const reader = await createUser();
    await assignRole(reader, 'EMP', unitA);
    clearGrantCache();
    expect(await answer(syncBatchesToReview(await as(reader), unitA))).toBe('PERMISSION_DENIED');
    expect(await answer(reviewSyncBatch(await as(reader), batchId, { version: 1 }))).toBe('PERMISSION_DENIED');
    expect(await answer(reviewSyncBatch(sa, batchId, { version: 7 }))).toBe('VERSION_CONFLICT');
    const done = await reviewSyncBatch(sa, batchId, { version: batch?.version as number });
    expect(done).toMatchObject({ id: batchId, version: 2 });
    expect(await answer(reviewSyncBatch(sa, batchId, { version: 2 }))).toBe('ALREADY_DECIDED');
    expect((await syncBatchesToReview(sa, unitA)).batches.map((b) => b.id)).not.toContain(batchId);
    expect((await recordsOf(sa, unitA, month, { employeeId: mia.employeeId })).days[0]?.offlineReview).toBeNull();
    const entry = await system((tx) =>
      tx.auditEntry.findFirst({
        where: { entityType: 'KioskDevice', entityId: phone.id, action: 'UPDATE' },
        orderBy: { occurredAt: 'desc' },
      }),
    );
    expect(JSON.stringify(entry?.changes)).toContain(batchId);
    expect(await answer(reviewSyncBatch(sa, newId(), { version: 1 }))).toBe('NOT_FOUND');
  });
});
