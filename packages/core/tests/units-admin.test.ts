// Hotels, module stages, go-live and parallel runs through the admin services (slice 1b-1:
// docs/plans/foundation.md M-1…M-14, foundation-1b.md M-15…M-21, decisions D-1…D-5).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  activateDueGoLives,
  approveGoLive,
  buildAuthContext,
  createHotel,
  disconnectDb,
  endParallelRuns,
  getUnit,
  listUnits,
  newId,
  rollout,
  setModuleRowStage,
  updateUnit,
  type UnitDetail,
} from '../src';
import { allocateProcessNumber } from '../src/platform/numbering/numbering.service';
import { assignRole, createUnit, createUser, system } from './helpers';

let unitA: string;
let unitB: string;
let superAdmin: string;
let director: string;
let employee: string;

const ctx = (userId: string, now?: Date) => buildAuthContext(userId, now ? { now } : {});
function row(unit: UnitDetail, key: string) {
  const found = unit.rows.find((r) => r.key === key);
  if (!found) throw new Error(`no row ${key}`);
  return found;
}
const code = (error: unknown) => (error as { code?: string }).code;
const fails = async (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (e: unknown) => code(e),
  );

beforeAll(async () => {
  unitA = await createUnit('MAA');
  unitB = await createUnit('MBB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitA);
  employee = await createUser();
  await assignRole(employee, 'EMP', unitA);
});

afterAll(async () => {
  await disconnectDb();
});

describe('reading units (SA-01, SA-03)', () => {
  it('a Super Admin sees every unit; a hotel director only theirs; an employee none', async () => {
    const all = await listUnits(await ctx(superAdmin));
    expect(all.units.map((u) => u.code)).toEqual(expect.arrayContaining(['MAA', 'MBB']));
    expect(all.mayCreate).toBe(true);

    const own = await listUnits(await ctx(director));
    expect(own.units.map((u) => u.code)).toEqual(['MAA']);
    expect(own.mayCreate).toBe(false);

    expect(await fails(listUnits(await ctx(employee)))).toBe('PERMISSION_DENIED');
    expect(await fails(getUnit(await ctx(director), unitB))).toBe('NOT_FOUND');
  });

  it('every module row is listed; hr and tasks count as live in a unit without their rows', async () => {
    const unit = await getUnit(await ctx(superAdmin), unitA);
    expect(unit.rows).toHaveLength(18);
    expect(row(unit, 'hr').stage).toBe('PRODUCTION');
    expect(row(unit, 'roster-time')).toMatchObject({ stage: 'OFF', modules: ['roster', 'time'], neverOff: false });
    expect(unit.settings.absenceColleagueDisplay).toBe('SICK');
    expect(unit.may).toEqual({ edit: true, manageModules: true, approveGoLive: true, setUnitSettings: true });
    expect((await getUnit(await ctx(director), unitA)).may).toMatchObject({ edit: false, manageModules: false, approveGoLive: false });
  });
});

describe('creating and editing a hotel (D-5, M-1…M-3)', () => {
  it('a new hotel starts in setup with hr and tasks in test, and its creator sees it at once', async () => {
    const id = newId();
    const created = await createHotel(await ctx(superAdmin), id, { code: 'MNH', name: 'Test Neues Hotel', shortName: 'Neu' });
    expect(created).toMatchObject({ code: 'MNH', status: 'TEST', branding: { displayName: 'Test Neues Hotel', colours: null } });
    expect(row(created, 'hr').stage).toBe('TEST');
    expect(row(created, 'tasks').stage).toBe('TEST');
    expect(row(created, 'max').stage).toBe('OFF');
    // The same request again returns the same hotel.
    expect((await createHotel(await ctx(superAdmin), id, { code: 'MNH', name: 'Test Neues Hotel', shortName: 'Neu' })).id).toBe(id);
  });

  it('codes are three capital letters and unique; only Central creates hotels', async () => {
    expect(await fails(createHotel(await ctx(superAdmin), newId(), { code: 'MAA', name: 'x', shortName: 'x' }))).toBe('UNIT_CODE_TAKEN');
    expect(await fails(createHotel(await ctx(superAdmin), newId(), { code: 'MA', name: 'x', shortName: 'x' }))).toBe('VALIDATION_ERROR');
    expect(await fails(createHotel(await ctx(director), newId(), { code: 'MZZ', name: 'x', shortName: 'x' }))).toBe('PERMISSION_DENIED');
  });

  it('name and colours change with the version; the group colours come back with null', async () => {
    const admin = await ctx(superAdmin);
    const before = await getUnit(admin, unitA);
    const after = await updateUnit(admin, unitA, {
      version: before.version,
      name: 'Test MAA neu',
      colours: { primary: '#112233', accent: '#445566' },
    });
    expect(after).toMatchObject({ name: 'Test MAA neu', branding: { displayName: 'Test MAA neu', colours: { primary: '#112233' } } });
    expect(await fails(updateUnit(admin, unitA, { version: before.version, name: 'stale' }))).toBe('VERSION_CONFLICT');
    expect((await updateUnit(admin, unitA, { version: after.version, colours: null })).branding.colours).toBeNull();
  });

  it('the code can change until the first process number fixes it', async () => {
    const admin = await ctx(superAdmin);
    const id = (await createHotel(admin, newId(), { code: 'MCF', name: 'Test Code', shortName: 'Code' })).id;
    let unit = await updateUnit(await ctx(superAdmin), id, { version: (await getUnit(await ctx(superAdmin), id)).version, code: 'MCG' });
    expect(unit.code).toBe('MCG');
    await system((tx) => allocateProcessNumber(tx, { unitId: id, type: 'REP', entityType: 'Task', entityId: newId() }));
    unit = await getUnit(await ctx(superAdmin), id);
    expect(unit.codeFixed).toBe(true);
    expect(await fails(updateUnit(await ctx(superAdmin), id, { version: unit.version, code: 'MCH' }))).toBe('UNIT_CODE_FIXED');
  });
});

describe('module stages (M-5…M-8, M-15…M-17, D-2, D-3)', () => {
  it('a row switches its modules together: off → test → pilot → test', async () => {
    const admin = await ctx(superAdmin);
    let unit = await setModuleRowStage(admin, unitB, 'roster-time', { from: 'OFF', to: 'TEST' });
    expect(row(unit, 'roster-time').stage).toBe('TEST');
    const stages = await system((tx) => tx.unitModule.findMany({ where: { unitId: unitB, module: { in: ['roster', 'time'] } } }));
    expect(stages.map((s) => s.stage)).toEqual(['TEST', 'TEST']);
    unit = await setModuleRowStage(admin, unitB, 'roster-time', { from: 'TEST', to: 'PILOT' });
    expect(row(unit, 'roster-time').stage).toBe('PILOT');
    unit = await setModuleRowStage(admin, unitB, 'roster-time', { from: 'PILOT', to: 'TEST' });
    expect(row(unit, 'roster-time').stage).toBe('TEST');
  });

  it("refuses what the state chart and the rules don't allow", async () => {
    const admin = await ctx(superAdmin);
    expect(await fails(setModuleRowStage(admin, unitB, 'max', { from: 'OFF', to: 'PILOT' }))).toBe('INVALID_STATE');
    expect(await fails(setModuleRowStage(admin, unitB, 'max', { from: 'TEST', to: 'PILOT' }))).toBe('VERSION_CONFLICT');
    expect(await fails(setModuleRowStage(admin, unitB, 'roster-time', { from: 'TEST', to: 'PRODUCTION' }))).toBe('GO_LIVE_RECORD_REQUIRED');
    expect(await fails(setModuleRowStage(admin, unitB, 'roster-time', { from: 'TEST', to: 'OFF' }))).toBe('REASON_REQUIRED');
    expect(await fails(setModuleRowStage(admin, unitB, 'hr', { from: 'PRODUCTION', to: 'OFF', reason: 'x' }))).toBe('MODULE_ALWAYS_ON');
    expect(await fails(setModuleRowStage(await ctx(director), unitA, 'max', { from: 'OFF', to: 'TEST' }))).toBe('PERMISSION_DENIED');
    expect(await fails(setModuleRowStage(admin, unitB, 'nonsense', { from: 'OFF', to: 'TEST' }))).toBe('NOT_FOUND');
  });

  it('switching off keeps the reason in the audit log', async () => {
    const admin = await ctx(superAdmin);
    await setModuleRowStage(admin, unitB, 'max', { from: 'OFF', to: 'TEST' });
    const unit = await setModuleRowStage(admin, unitB, 'max', { from: 'TEST', to: 'OFF', reason: 'MAX rules not confirmed' });
    expect(row(unit, 'max').stage).toBe('OFF');
    const entry = await system((tx) =>
      tx.auditEntry.findFirst({ where: { unitId: unitB, entityType: 'UnitModule', reason: 'MAX rules not confirmed' } }),
    );
    expect(entry?.action).toBe('STATUS_CHANGE');
  });

  it('a pilot start appears in the go-live log', async () => {
    const admin = await ctx(superAdmin);
    await setModuleRowStage(admin, unitB, 'absence', { from: 'OFF', to: 'TEST' });
    await setModuleRowStage(admin, unitB, 'absence', { from: 'TEST', to: 'PILOT' });
    const unit = await getUnit(admin, unitB);
    expect(unit.goLiveLog.find((e) => e.kind === 'PILOT' && e.rows.includes('absence'))).toBeTruthy();
  });
});

describe('go-live (M-6, M-18…M-21, D-4)', () => {
  it('one approval covers several rows: one record per module, one log entry, production today', async () => {
    const admin = await ctx(superAdmin);
    const id = (await createHotel(admin, newId(), { code: 'MGL', name: 'Test Go-live', shortName: 'GL' })).id;
    const fresh = await ctx(superAdmin);
    await setModuleRowStage(fresh, id, 'roster-time', { from: 'OFF', to: 'TEST' });
    await setModuleRowStage(fresh, id, 'roster-time', { from: 'TEST', to: 'PILOT' });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(fresh.now);
    const unit = await approveGoLive(fresh, id, { rows: ['roster-time', 'hr'], effectiveDate: today });
    expect(row(unit, 'roster-time').stage).toBe('PRODUCTION');
    expect(row(unit, 'hr').stage).toBe('PRODUCTION');
    expect(unit.status).toBe('PRODUCTION');
    const records = await system((tx) => tx.goLiveRecord.findMany({ where: { unitId: id } }));
    expect(records.map((r) => r.module).sort()).toEqual(['hr', 'roster', 'time']);
    expect(new Set(records.map((r) => r.approvedAt.toISOString())).size).toBe(1);
    const goLives = unit.goLiveLog.filter((e) => e.kind === 'GO_LIVE');
    expect(goLives).toHaveLength(1);
    expect(goLives[0]).toMatchObject({ rows: ['hr', 'roster-time'], effectiveDate: today, releaseVersion: 'dev' });
    expect(await system((tx) => tx.unit.findUniqueOrThrow({ where: { id } }))).toMatchObject({ status: 'ACTIVE' });

    expect(await fails(approveGoLive(fresh, id, { rows: ['roster-time'], effectiveDate: today }))).toBe('INVALID_STATE');
    expect(await fails(approveGoLive(fresh, id, { rows: ['max'], effectiveDate: today }))).toBe('INVALID_STATE');
    expect(await fails(approveGoLive(fresh, id, { rows: ['tasks'], effectiveDate: '2020-01-01' }))).toBe('VALIDATION_ERROR');
    expect(await fails(approveGoLive(await ctx(director), unitA, { rows: ['hr'], effectiveDate: today }))).toBe('PERMISSION_DENIED');
  });

  it('a future date waits in pilot; the job switches it on that day', async () => {
    const admin = await ctx(superAdmin);
    await setModuleRowStage(admin, unitB, 'payroll', { from: 'OFF', to: 'TEST' });
    await setModuleRowStage(admin, unitB, 'payroll', { from: 'TEST', to: 'PILOT' });
    const unit = await approveGoLive(admin, unitB, { rows: ['payroll'], effectiveDate: '2099-04-01' });
    expect(row(unit, 'payroll')).toMatchObject({ stage: 'PILOT', pendingGoLive: { effectiveDate: '2099-04-01' } });

    // The job switches every waiting go-live in the database (other test files leave some): this row is what counts.
    await activateDueGoLives(new Date('2099-03-31T12:00:00Z'));
    expect(row(await getUnit(admin, unitB), 'payroll')).toMatchObject({ stage: 'PILOT', pendingGoLive: { effectiveDate: '2099-04-01' } });
    // 00:30 in Berlin on 1 April is still 31 March in UTC.
    expect((await activateDueGoLives(new Date('2099-03-31T22:30:00Z'))).activated).toBeGreaterThanOrEqual(1);
    expect(row(await getUnit(admin, unitB), 'payroll')).toMatchObject({ stage: 'PRODUCTION', since: '2099-04-01', pendingGoLive: null });
  });

  it('a manual stage change cancels an approval that is still waiting', async () => {
    const admin = await ctx(superAdmin);
    await setModuleRowStage(admin, unitB, 'contracts', { from: 'OFF', to: 'TEST' });
    await approveGoLive(admin, unitB, { rows: ['contracts'], effectiveDate: '2099-05-01' });
    const unit = await setModuleRowStage(admin, unitB, 'contracts', { from: 'TEST', to: 'PILOT' });
    expect(row(unit, 'contracts')).toMatchObject({ stage: 'PILOT', pendingGoLive: null });
    await activateDueGoLives(new Date('2099-05-02T12:00:00Z'));
    expect(row(await getUnit(admin, unitB), 'contracts')).toMatchObject({ stage: 'PILOT', pendingGoLive: null });
  });

  it('a parallel run starts with the go-live and ends with a reason', async () => {
    const admin = await ctx(superAdmin);
    await setModuleRowStage(admin, unitB, 'complaints', { from: 'OFF', to: 'TEST' });
    expect(
      await fails(
        approveGoLive(admin, unitB, {
          rows: ['complaints'],
          effectiveDate: '2099-06-01',
          parallelRun: { legacySystem: 'Old', plannedEndOn: '2099-05-31' },
        }),
      ),
    ).toBe('VALIDATION_ERROR');
    let unit = await approveGoLive(admin, unitB, {
      rows: ['complaints'],
      effectiveDate: '2099-06-01',
      parallelRun: { legacySystem: 'Altsystem', plannedEndOn: '2099-06-30' },
    });
    const run = row(unit, 'complaints').parallelRun;
    if (!run) throw new Error('no parallel run');
    expect(run).toMatchObject({ legacySystem: 'Altsystem', startsOn: '2099-06-01', plannedEndOn: '2099-06-30' });
    expect(unit.goLiveLog.find((e) => e.rows.includes('complaints'))?.parallelRunUntil).toBe('2099-06-30');

    expect(await fails(endParallelRuns(admin, unitB, { runIds: run.runIds, endedOn: '2099-06-20', reason: ' ' }))).toBe('REASON_REQUIRED');
    unit = await endParallelRuns(admin, unitB, { runIds: run.runIds, endedOn: '2099-06-20', reason: 'No differences' });
    expect(row(unit, 'complaints').parallelRun).toBeNull();
    expect(await fails(endParallelRuns(admin, unitB, { runIds: run.runIds, endedOn: '2099-06-21', reason: 'again' }))).toBe(
      'INVALID_STATE',
    );
  });

  it('the rollout view lists every unit the person may see, with its rows', async () => {
    const view = await rollout(await ctx(superAdmin));
    const b = view.units.find((u) => u.id === unitB);
    expect(b?.rows).toHaveLength(18);
    expect(b?.mayApprove).toBe(true);
    expect(view.releaseVersion).toBe('dev');
    expect((await rollout(await ctx(director))).units.map((u) => u.id)).toEqual([unitA]);
  });
});
