// Review of the units module (20 Nov 2026): integration tests that prove or refute the findings of a
// static review (U1, U2, U5 here; U3 in review-units-races.test.ts; U4 in apps/web/tests/review-units-routes.test.ts)
// and cover the basic behaviour of src/modules/units/units.service.ts. A test marked `it.fails`
// asserts the correct behaviour and fails today because of the defect named in the line above it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  activateDueGoLives,
  approveGoLive,
  berlinDate,
  buildAuthContext,
  createHotel,
  disconnectDb,
  endParallelRuns,
  getUnit,
  isAppError,
  listUnits,
  newId,
  rollout,
  setModuleRowStage,
  updateUnit,
  type UnitDetail,
} from '../src';
import { assignRole, createUnit, createUser, system } from './helpers';

const ctx = (userId: string, now?: Date) => buildAuthContext(userId, now ? { now } : {});
function row(unit: UnitDetail, key: string) {
  const found = unit.rows.find((r) => r.key === key);
  if (!found) throw new Error(`no row ${key}`);
  return found;
}
const code = (error: unknown) => (isAppError(error) ? error.code : `NOT_APP_ERROR: ${String(error)}`);
const fails = async (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (e: unknown) => code(e),
  );
const today = () => berlinDate(new Date());

// Units, created before any context is built so every grant cache sees them.
const UNIT_KEYS = [
  'A',
  'B',
  'U1a',
  'U1b',
  'U1c',
  'U1d',
  'U2a',
  'U5',
  'STAGES',
  'PAIRS',
  'GOLIVE',
  'BOUND',
  'ARCH',
  'EDIT',
  'RUNS',
] as const;
const U = {} as Record<(typeof UNIT_KEYS)[number], string>;
let superAdmin: string;
let director: string;
let employee: string;
let central: string;

beforeAll(async () => {
  // Codes: F + two letters (no other test file uses F). All test files share one database, so a code
  // must be unique across them, and only one Central may exist: reuse it when another file made it.
  const letters = 'ABCDEFGHIJKLMNOP';
  for (const [i, key] of UNIT_KEYS.entries()) U[key] = await createUnit(`F${letters[i]}${letters[i]}`);
  central =
    (await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } })))?.id ??
    (await createUnit('FZC', 'CENTRAL'));
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', U.A);
  employee = await createUser();
  await assignRole(employee, 'EMP', U.A);
});

afterAll(async () => {
  // The go-live job works on every hotel in the shared test database, and units-admin.test.ts counts
  // what it activates: leave no approval of this file's hotels (codes F…) waiting.
  await system(async (tx) => {
    const mine = await tx.unit.findMany({ where: { code: { startsWith: 'F' } }, select: { id: true } });
    await tx.unitModule.updateMany({
      where: { unitId: { in: mine.map((u) => u.id) }, stage: { not: 'PRODUCTION' }, currentGoLiveId: { not: null } },
      data: { currentGoLiveId: null },
    });
  });
  await disconnectDb();
});

/** A row in PILOT with an approval for 2099-05-01 and a parallel run to 2099-05-31, then "back to test". */
async function cancelledApprovalWithRun(unitId: string, rowKey = 'complaints') {
  const admin = await ctx(superAdmin);
  await setModuleRowStage(admin, unitId, rowKey, { from: 'OFF', to: 'TEST' });
  await setModuleRowStage(admin, unitId, rowKey, { from: 'TEST', to: 'PILOT' });
  const approved = await approveGoLive(admin, unitId, {
    rows: [rowKey],
    effectiveDate: '2099-05-01',
    parallelRun: { legacySystem: 'Altsystem', plannedEndOn: '2099-05-31' },
  });
  expect(row(approved, rowKey)).toMatchObject({
    stage: 'PILOT',
    pendingGoLive: { effectiveDate: '2099-05-01' },
    parallelRun: { startsOn: '2099-05-01', plannedEndOn: '2099-05-31' },
  });
  return setModuleRowStage(admin, unitId, rowKey, { from: 'PILOT', to: 'TEST' });
}

// ── U1: cancelling an approval and its parallel run ─────────────────────────

describe('U1: cancelling an approval with a parallel run', () => {
  it('back to test cancels the waiting approval (baseline)', async () => {
    const unit = await cancelledApprovalWithRun(U.U1a);
    expect(row(unit, 'complaints')).toMatchObject({ stage: 'TEST', pendingGoLive: null });
  });

  // KNOWN-ISSUE: cancelling an approval leaves its parallel run open
  it.fails('U1a: after back to test, the row no longer reports the parallel run of the cancelled approval', async () => {
    const unit = await getUnit(await ctx(superAdmin), U.U1a);
    expect(row(unit, 'complaints').parallelRun).toBeNull();
  });

  // KNOWN-ISSUE: the overlap check compares only the planned end with the new go-live date
  it.fails('U1b: a new approval with a run 2099-04-01…2099-04-15 is accepted (no overlap with 2099-05-01…2099-05-31)', async () => {
    await cancelledApprovalWithRun(U.U1b);
    const unit = await approveGoLive(await ctx(superAdmin), U.U1b, {
      rows: ['complaints'],
      effectiveDate: '2099-04-01',
      parallelRun: { legacySystem: 'Altsystem', plannedEndOn: '2099-04-15' },
    });
    expect(row(unit, 'complaints')).toMatchObject({ pendingGoLive: { effectiveDate: '2099-04-01' } });
  });

  // KNOWN-ISSUE: an ended run still blocks its dates in the database but the service check ignores it (500)
  it.fails(
    'U1c: after ending the old run on 2099-05-01, an approval with a run covering that day answers an AppError or succeeds',
    async () => {
      await cancelledApprovalWithRun(U.U1c);
      const admin = await ctx(superAdmin);
      const open = await system((tx) => tx.moduleParallelRun.findMany({ where: { unitId: U.U1c, endedOn: null } }));
      if (open.length > 0) {
        await endParallelRuns(admin, U.U1c, { runIds: open.map((r) => r.id), endedOn: '2099-05-01', reason: 'Approval cancelled' });
      }
      const outcome = await approveGoLive(admin, U.U1c, {
        rows: ['complaints'],
        effectiveDate: '2099-04-20',
        parallelRun: { legacySystem: 'Altsystem', plannedEndOn: '2099-05-10' },
      }).then(
        () => 'resolved',
        (e: unknown) => (isAppError(e) ? 'APP_ERROR' : `NOT_APP_ERROR: ${String(e).slice(0, 200)}`),
      );
      expect(['resolved', 'APP_ERROR']).toContain(outcome);
    },
  );

  // KNOWN-ISSUE: an ended run still blocks its dates in the database but the service check ignores it (500)
  it.fails(
    'U1d (same root, no cancellation): a new run overlapping an ended run is refused with PERIOD_OVERLAP, not a database error',
    async () => {
      const admin = await ctx(superAdmin);
      await setModuleRowStage(admin, U.U1d, 'meetings', { from: 'OFF', to: 'TEST' });
      await approveGoLive(admin, U.U1d, {
        rows: ['meetings'],
        effectiveDate: '2099-06-01',
        parallelRun: { legacySystem: 'Alt', plannedEndOn: '2099-06-30' },
      });
      await activateDueGoLives(new Date('2099-06-01T08:00:00Z'));
      const live = await getUnit(admin, U.U1d);
      expect(row(live, 'meetings').stage).toBe('PRODUCTION');
      const runIds = row(live, 'meetings').parallelRun?.runIds ?? [];
      await endParallelRuns(admin, U.U1d, { runIds, endedOn: '2099-06-20', reason: 'No differences' });
      await setModuleRowStage(admin, U.U1d, 'meetings', { from: 'PRODUCTION', to: 'PILOT' });
      // The old run covered 2099-06-01…2099-06-20; the new one 2099-06-10…2099-06-25 overlaps it.
      expect(
        await fails(
          approveGoLive(admin, U.U1d, {
            rows: ['meetings'],
            effectiveDate: '2099-06-10',
            parallelRun: { legacySystem: 'Alt', plannedEndOn: '2099-06-25' },
          }),
        ),
      ).toBe('PERIOD_OVERLAP');
    },
  );
});

// ── U2: the go-live log and the unit status after a cancellation ─────────────

describe('U2: a cancelled approval', () => {
  // KNOWN-ISSUE: a cancelled approval still appears in the go-live log as a go-live
  it.fails('U2a: does not appear in the go-live log as an ordinary go-live', async () => {
    const admin = await ctx(superAdmin);
    await setModuleRowStage(admin, U.U2a, 'contracts', { from: 'OFF', to: 'TEST' });
    await approveGoLive(admin, U.U2a, { rows: ['contracts'], effectiveDate: '2099-05-01' });
    const unit = await setModuleRowStage(admin, U.U2a, 'contracts', { from: 'TEST', to: 'PILOT' });
    expect(row(unit, 'contracts').pendingGoLive).toBeNull();
    expect(unit.goLiveLog.filter((e) => e.kind === 'GO_LIVE' && e.rows.includes('contracts'))).toEqual([]);
  });

  it('U2b-1 (documented): a first approval with a future date sets the hotel ACTIVE at once', async () => {
    const admin = await ctx(superAdmin);
    const id = (await createHotel(admin, newId(), { code: 'FHA', name: 'Test U2b', shortName: 'U2b' })).id;
    const fresh = await ctx(superAdmin);
    await approveGoLive(fresh, id, { rows: ['hr'], effectiveDate: '2099-05-01' });
    expect((await system((tx) => tx.unit.findUniqueOrThrow({ where: { id } }))).status).toBe('ACTIVE');
  });

  // KNOWN-ISSUE: cancelling the only approval leaves a new hotel ACTIVE
  it.fails('U2b-2: cancelling the only (future) approval of a new hotel takes it back to SETUP', async () => {
    const admin = await ctx(superAdmin);
    const id = (await createHotel(admin, newId(), { code: 'FHB', name: 'Test U2b2', shortName: 'U2b2' })).id;
    const fresh = await ctx(superAdmin);
    await approveGoLive(fresh, id, { rows: ['hr'], effectiveDate: '2099-05-01' });
    await setModuleRowStage(fresh, id, 'hr', { from: 'TEST', to: 'PILOT' });
    expect((await system((tx) => tx.unit.findUniqueOrThrow({ where: { id } }))).status).toBe('SETUP');
  });
});

// ── U5: withdrawing production ───────────────────────────────────────────────

describe('U5: withdrawing production', () => {
  // KNOWN-ISSUE: withdrawing production shows in the go-live log as a pilot start
  it.fails('a withdrawal PRODUCTION → PILOT is not listed as a pilot start', async () => {
    const admin = await ctx(superAdmin);
    await setModuleRowStage(admin, U.U5, 'technology', { from: 'OFF', to: 'TEST' });
    await approveGoLive(admin, U.U5, { rows: ['technology'], effectiveDate: today() });
    const unit = await setModuleRowStage(admin, U.U5, 'technology', { from: 'PRODUCTION', to: 'PILOT' });
    expect(row(unit, 'technology').stage).toBe('PILOT');
    expect(unit.goLiveLog.filter((e) => e.kind === 'PILOT' && e.rows.includes('technology'))).toEqual([]);
  });
});

// ── Reading and permissions ──────────────────────────────────────────────────

describe('reading and permissions', () => {
  it('a hotel director sees only their hotel in the list, the detail and the rollout, including its log', async () => {
    const admin = await ctx(superAdmin);
    // Something in hotel B's go-live log.
    await setModuleRowStage(admin, U.B, 'max', { from: 'OFF', to: 'TEST' });
    await setModuleRowStage(admin, U.B, 'max', { from: 'TEST', to: 'PILOT' });
    const d = await ctx(director);
    expect((await listUnits(d)).units.map((u) => u.id)).toEqual([U.A]);
    expect(await fails(getUnit(d, U.B))).toBe('NOT_FOUND');
    expect(await fails(getUnit(d, central))).toBe('NOT_FOUND');
    expect(await fails(getUnit(d, newId()))).toBe('NOT_FOUND');
    const view = await rollout(d);
    expect(view.units.map((u) => u.id)).toEqual([U.A]);
    expect(view.goLiveLog.every((e) => e.unitId === U.A)).toBe(true);
    expect(view.units[0]?.mayApprove).toBe(false);
  });

  it('an employee may read nothing and change nothing', async () => {
    const e = await ctx(employee);
    expect(await fails(listUnits(e))).toBe('PERMISSION_DENIED');
    expect(await fails(getUnit(e, U.A))).toBe('PERMISSION_DENIED');
    expect(await fails(rollout(e))).toBe('PERMISSION_DENIED');
    expect(await fails(updateUnit(e, U.A, { version: 1, name: 'x' }))).toBe('PERMISSION_DENIED');
    expect(await fails(setModuleRowStage(e, U.A, 'max', { from: 'OFF', to: 'TEST' }))).toBe('PERMISSION_DENIED');
    expect(await fails(approveGoLive(e, U.A, { rows: ['hr'], effectiveDate: '2099-01-01' }))).toBe('PERMISSION_DENIED');
    expect(await fails(createHotel(e, newId(), { code: 'FXE', name: 'x', shortName: 'x' }))).toBe('PERMISSION_DENIED');
  });

  it('a hotel director cannot create a hotel, edit their own or edit Central', async () => {
    const d = await ctx(director);
    expect(await fails(createHotel(d, newId(), { code: 'FXD', name: 'x', shortName: 'x' }))).toBe('PERMISSION_DENIED');
    const own = await getUnit(d, U.A);
    expect(await fails(updateUnit(d, U.A, { version: own.version, name: 'Mine' }))).toBe('PERMISSION_DENIED');
    expect(await fails(updateUnit(d, central, { version: 1, name: 'Central' }))).toBe('NOT_FOUND');
    expect(await fails(updateUnit(d, U.B, { version: 1, name: 'Other' }))).toBe('NOT_FOUND');
    expect(await fails(approveGoLive(d, U.A, { rows: ['hr'], effectiveDate: '2099-01-01' }))).toBe('PERMISSION_DENIED');
  });

  it("a Super Admin cannot end another hotel's parallel run through their own hotel's id", async () => {
    const admin = await ctx(superAdmin);
    await setModuleRowStage(admin, U.RUNS, 'training', { from: 'OFF', to: 'TEST' });
    const unit = await approveGoLive(admin, U.RUNS, {
      rows: ['training'],
      effectiveDate: '2099-09-01',
      parallelRun: { legacySystem: 'Alt', plannedEndOn: '2099-09-30' },
    });
    const runIds = row(unit, 'training').parallelRun?.runIds ?? [];
    expect(runIds).toHaveLength(1);
    expect(await fails(endParallelRuns(admin, U.A, { runIds, endedOn: '2099-09-10', reason: 'x' }))).toBe('NOT_FOUND');
    expect(await fails(endParallelRuns(admin, U.RUNS, { runIds: [newId()], endedOn: '2099-09-10', reason: 'x' }))).toBe('NOT_FOUND');
    expect(await fails(endParallelRuns(admin, U.RUNS, { runIds, endedOn: '2099-08-31', reason: 'x' }))).toBe('VALIDATION_ERROR');
    const ended = await endParallelRuns(admin, U.RUNS, { runIds, endedOn: '2099-09-10', reason: 'Fine' });
    expect(row(ended, 'training').parallelRun).toBeNull();
    expect(await fails(endParallelRuns(admin, U.RUNS, { runIds, endedOn: '2099-09-11', reason: 'again' }))).toBe('INVALID_STATE');
  });
});

// ── Creating and editing ─────────────────────────────────────────────────────

describe('creating a hotel', () => {
  it('creates, and a retry with the same id returns the existing hotel', async () => {
    const id = newId();
    const created = await createHotel(await ctx(superAdmin), id, { code: 'FNA', name: 'Test Neu A', shortName: 'NeuA' });
    expect(created).toMatchObject({ id, type: 'HOTEL', code: 'FNA', name: 'Test Neu A', shortName: 'NeuA', codeFixed: false });
    expect((await system((tx) => tx.unit.findUniqueOrThrow({ where: { id } }))).status).toBe('SETUP');
    const again = await createHotel(await ctx(superAdmin), id, { code: 'FNA', name: 'Test Neu A', shortName: 'NeuA' });
    expect(again.id).toBe(id);
    expect(await system((tx) => tx.unit.count({ where: { code: 'FNA' } }))).toBe(1);
  });

  it('the same id with different data returns the existing hotel unchanged', async () => {
    const id = newId();
    await createHotel(await ctx(superAdmin), id, { code: 'FNB', name: 'Test Neu B', shortName: 'NeuB' });
    const other = await createHotel(await ctx(superAdmin), id, { code: 'FNC', name: 'Something else', shortName: 'Else' });
    expect(other).toMatchObject({ id, code: 'FNB', name: 'Test Neu B' });
    expect(await system((tx) => tx.unit.count({ where: { code: 'FNC' } }))).toBe(0);
  });

  it('refuses a code that is not three capital letters, or that another unit has', async () => {
    const admin = await ctx(superAdmin);
    for (const bad of ['RA', 'RAAA', 'raa', 'Rbb', 'R1A', 'RÄA', '']) {
      expect(await fails(createHotel(admin, newId(), { code: bad, name: 'x', shortName: 'x' })), bad).toBe('VALIDATION_ERROR');
    }
    expect(await fails(createHotel(admin, newId(), { code: 'FAA', name: 'x', shortName: 'x' }))).toBe('UNIT_CODE_TAKEN');
    const centralCode = (await system((tx) => tx.unit.findUniqueOrThrow({ where: { id: central }, select: { code: true } }))).code;
    expect(await fails(createHotel(admin, newId(), { code: centralCode, name: 'x', shortName: 'x' }))).toBe('UNIT_CODE_TAKEN');
  });
});

describe('editing a unit', () => {
  it('changes names and code, keeps the version honest, refuses stale versions and taken codes', async () => {
    const admin = await ctx(superAdmin);
    const before = await getUnit(admin, U.EDIT);
    const after = await updateUnit(admin, U.EDIT, { version: before.version, name: 'Test Edit neu', shortName: 'Edit', code: 'FQQ' });
    expect(after).toMatchObject({ name: 'Test Edit neu', shortName: 'Edit', code: 'FQQ', version: before.version + 1 });
    expect(after.branding.displayName).toBe('Test Edit neu');
    expect(await fails(updateUnit(admin, U.EDIT, { version: before.version, name: 'stale' }))).toBe('VERSION_CONFLICT');
    expect(await fails(updateUnit(admin, U.EDIT, { version: after.version, code: 'FAA' }))).toBe('UNIT_CODE_TAKEN');
    expect(await fails(updateUnit(admin, U.EDIT, { version: after.version, code: 'rqr' }))).toBe('VALIDATION_ERROR');
    expect(await fails(updateUnit(admin, newId(), { version: 1, name: 'x' }))).toBe('NOT_FOUND');
    // A Super Admin may edit Central.
    const c = await getUnit(admin, central);
    expect((await updateUnit(admin, central, { version: c.version, shortName: 'Zentrale' })).shortName).toBe('Zentrale');
  });

  // KNOWN-ISSUE: a colour-only edit does not change the unit version, so a stale edit overwrites it
  it.fails('a colour change counts as a change: a second edit with the old version is refused', async () => {
    const admin = await ctx(superAdmin);
    const before = await getUnit(admin, U.EDIT);
    await updateUnit(admin, U.EDIT, { version: before.version, colours: { primary: '#111111', accent: '#222222' } });
    // Another person, who loaded the page before the first change:
    expect(await fails(updateUnit(admin, U.EDIT, { version: before.version, colours: { primary: '#333333', accent: '#444444' } }))).toBe(
      'VERSION_CONFLICT',
    );
  });
});

// ── Module stages ────────────────────────────────────────────────────────────

describe('module stages', () => {
  it('every allowed change works and moves all modules of the row', async () => {
    const admin = await ctx(superAdmin);
    let unit = await setModuleRowStage(admin, U.STAGES, 'accounting-budget', { from: 'OFF', to: 'TEST' });
    expect(row(unit, 'accounting-budget').stage).toBe('TEST');
    unit = await setModuleRowStage(admin, U.STAGES, 'accounting-budget', { from: 'TEST', to: 'PILOT' });
    expect(row(unit, 'accounting-budget').stage).toBe('PILOT');
    unit = await setModuleRowStage(admin, U.STAGES, 'accounting-budget', { from: 'PILOT', to: 'TEST' });
    expect(row(unit, 'accounting-budget').stage).toBe('TEST');
    unit = await setModuleRowStage(admin, U.STAGES, 'accounting-budget', { from: 'TEST', to: 'OFF', reason: 'Not yet' });
    expect(row(unit, 'accounting-budget').stage).toBe('OFF');
    await setModuleRowStage(admin, U.STAGES, 'accounting-budget', { from: 'OFF', to: 'TEST' });
    await setModuleRowStage(admin, U.STAGES, 'accounting-budget', { from: 'TEST', to: 'PILOT' });
    unit = await setModuleRowStage(admin, U.STAGES, 'accounting-budget', { from: 'PILOT', to: 'OFF', reason: 'Stop pilot' });
    expect(row(unit, 'accounting-budget').stage).toBe('OFF');
    // Production, then withdraw to pilot, then off.
    await setModuleRowStage(admin, U.STAGES, 'accounting-budget', { from: 'OFF', to: 'TEST' });
    unit = await approveGoLive(admin, U.STAGES, { rows: ['accounting-budget'], effectiveDate: today() });
    expect(row(unit, 'accounting-budget')).toMatchObject({ stage: 'PRODUCTION', since: today(), pendingGoLive: null });
    unit = await setModuleRowStage(admin, U.STAGES, 'accounting-budget', { from: 'PRODUCTION', to: 'PILOT' });
    expect(row(unit, 'accounting-budget').stage).toBe('PILOT');
    await approveGoLive(admin, U.STAGES, { rows: ['accounting-budget'], effectiveDate: today() });
    unit = await setModuleRowStage(admin, U.STAGES, 'accounting-budget', { from: 'PRODUCTION', to: 'OFF', reason: 'Withdrawn' });
    expect(row(unit, 'accounting-budget').stage).toBe('OFF');
    const stages = await system((tx) =>
      tx.unitModule.findMany({
        where: { unitId: U.STAGES, module: { in: ['accounting', 'budget'] } },
        select: { stage: true, currentGoLiveId: true },
      }),
    );
    expect(stages).toEqual([
      { stage: 'OFF', currentGoLiveId: null },
      { stage: 'OFF', currentGoLiveId: null },
    ]);
  });

  it('every change outside the chart is refused and changes nothing', async () => {
    const admin = await ctx(superAdmin);
    const u = U.PAIRS;
    // max OFF, absence TEST, payroll PILOT, contracts PRODUCTION.
    await setModuleRowStage(admin, u, 'absence', { from: 'OFF', to: 'TEST' });
    await setModuleRowStage(admin, u, 'payroll', { from: 'OFF', to: 'TEST' });
    await setModuleRowStage(admin, u, 'payroll', { from: 'TEST', to: 'PILOT' });
    await setModuleRowStage(admin, u, 'contracts', { from: 'OFF', to: 'TEST' });
    await approveGoLive(admin, u, { rows: ['contracts'], effectiveDate: today() });
    const at = { OFF: 'max', TEST: 'absence', PILOT: 'payroll', PRODUCTION: 'contracts' } as const;
    const refused: [keyof typeof at, 'OFF' | 'TEST' | 'PILOT' | 'PRODUCTION', string][] = [
      ['OFF', 'OFF', 'INVALID_STATE'],
      ['OFF', 'PILOT', 'INVALID_STATE'],
      ['OFF', 'PRODUCTION', 'GO_LIVE_RECORD_REQUIRED'],
      ['TEST', 'TEST', 'INVALID_STATE'],
      ['TEST', 'PRODUCTION', 'GO_LIVE_RECORD_REQUIRED'],
      ['PILOT', 'PILOT', 'INVALID_STATE'],
      ['PILOT', 'PRODUCTION', 'GO_LIVE_RECORD_REQUIRED'],
      ['PRODUCTION', 'TEST', 'INVALID_STATE'],
      ['PRODUCTION', 'PRODUCTION', 'GO_LIVE_RECORD_REQUIRED'],
    ];
    for (const [from, to, expected] of refused) {
      expect(await fails(setModuleRowStage(admin, u, at[from], { from, to, reason: 'x' })), `${from} → ${to}`).toBe(expected);
    }
    const unit = await getUnit(admin, u);
    expect([row(unit, 'max').stage, row(unit, 'absence').stage, row(unit, 'payroll').stage, row(unit, 'contracts').stage]).toEqual([
      'OFF',
      'TEST',
      'PILOT',
      'PRODUCTION',
    ]);
  });

  it('switching off needs a reason; hr and tasks never switch off; an unknown row is not found', async () => {
    const admin = await ctx(superAdmin);
    await setModuleRowStage(admin, U.STAGES, 'media', { from: 'OFF', to: 'TEST' });
    expect(await fails(setModuleRowStage(admin, U.STAGES, 'media', { from: 'TEST', to: 'OFF' }))).toBe('REASON_REQUIRED');
    expect(await fails(setModuleRowStage(admin, U.STAGES, 'media', { from: 'TEST', to: 'OFF', reason: '   ' }))).toBe('REASON_REQUIRED');
    expect(await fails(setModuleRowStage(admin, U.STAGES, 'hr', { from: 'PRODUCTION', to: 'OFF', reason: 'x' }))).toBe('MODULE_ALWAYS_ON');
    expect(await fails(setModuleRowStage(admin, U.STAGES, 'tasks', { from: 'PRODUCTION', to: 'OFF', reason: 'x' }))).toBe(
      'MODULE_ALWAYS_ON',
    );
    expect(await fails(setModuleRowStage(admin, U.STAGES, 'roster', { from: 'OFF', to: 'TEST' }))).toBe('NOT_FOUND');
    expect(await fails(setModuleRowStage(admin, newId(), 'media', { from: 'OFF', to: 'TEST' }))).not.toBe('resolved');
    // hr without a row counts as live and can be withdrawn to pilot.
    expect(row(await setModuleRowStage(admin, U.STAGES, 'hr', { from: 'PRODUCTION', to: 'PILOT' }), 'hr').stage).toBe('PILOT');
  });

  it('a stale "from" answers VERSION_CONFLICT', async () => {
    const admin = await ctx(superAdmin);
    expect(await fails(setModuleRowStage(admin, U.STAGES, 'reports', { from: 'TEST', to: 'PILOT' }))).toBe('VERSION_CONFLICT');
  });
});

// ── Go-live ──────────────────────────────────────────────────────────────────

describe('go-live', () => {
  it('today goes live at once; a future date waits; a second approval while one waits is refused', async () => {
    const admin = await ctx(superAdmin);
    const u = U.GOLIVE;
    await setModuleRowStage(admin, u, 'roster-time', { from: 'OFF', to: 'TEST' });
    await setModuleRowStage(admin, u, 'notices-knowledge', { from: 'OFF', to: 'TEST' });
    let unit = await approveGoLive(admin, u, { rows: ['roster-time'], effectiveDate: today(), note: 'Go' });
    expect(row(unit, 'roster-time')).toMatchObject({ stage: 'PRODUCTION', since: today() });
    unit = await approveGoLive(admin, u, { rows: ['notices-knowledge'], effectiveDate: '2099-03-01' });
    expect(row(unit, 'notices-knowledge')).toMatchObject({
      stage: 'TEST',
      pendingGoLive: { effectiveDate: '2099-03-01', releaseVersion: 'dev' },
    });
    expect(await fails(approveGoLive(admin, u, { rows: ['notices-knowledge'], effectiveDate: '2099-03-02' }))).toBe('INVALID_STATE');
    expect(await fails(approveGoLive(admin, u, { rows: ['roster-time'], effectiveDate: '2099-03-02' }))).toBe('INVALID_STATE');
    expect(await fails(approveGoLive(admin, u, { rows: ['max'], effectiveDate: '2099-03-02' }))).toBe('INVALID_STATE');
  });

  it('validates rows, dates and the parallel run end', async () => {
    const admin = await ctx(superAdmin);
    const u = U.GOLIVE;
    await setModuleRowStage(admin, u, 'emergency', { from: 'OFF', to: 'TEST' });
    expect(await fails(approveGoLive(admin, u, { rows: [], effectiveDate: '2099-03-01' }))).toBe('VALIDATION_ERROR');
    expect(await fails(approveGoLive(admin, u, { rows: ['nonsense'], effectiveDate: '2099-03-01' }))).toBe('VALIDATION_ERROR');
    expect(await fails(approveGoLive(admin, u, { rows: ['emergency', 'nonsense'], effectiveDate: '2099-03-01' }))).toBe('VALIDATION_ERROR');
    const runOn = (plannedEndOn: string) =>
      approveGoLive(admin, u, { rows: ['emergency'], effectiveDate: '2099-03-01', parallelRun: { legacySystem: 'Alt', plannedEndOn } });
    expect(await fails(runOn('2099-03-01'))).toBe('VALIDATION_ERROR');
    expect(await fails(runOn('2099-02-28'))).toBe('VALIDATION_ERROR');
    const unit = await runOn('2099-03-02');
    expect(row(unit, 'emergency').parallelRun).toMatchObject({ startsOn: '2099-03-01', plannedEndOn: '2099-03-02' });
  });

  it('"today" is the Berlin calendar day around midnight UTC (winter and summer)', async () => {
    const u = U.BOUND;
    const admin = await ctx(superAdmin);
    for (const key of ['conversations', 'media', 'reports', 'training'])
      await setModuleRowStage(admin, u, key, { from: 'OFF', to: 'TEST' });
    // 2099-01-10 23:30 UTC = 2099-01-11 00:30 in Berlin.
    const winterAfter = await ctx(superAdmin, new Date('2099-01-10T23:30:00Z'));
    expect(await fails(approveGoLive(winterAfter, u, { rows: ['conversations'], effectiveDate: '2099-01-10' }))).toBe('VALIDATION_ERROR');
    expect(row(await approveGoLive(winterAfter, u, { rows: ['conversations'], effectiveDate: '2099-01-11' }), 'conversations').stage).toBe(
      'PRODUCTION',
    );
    // 2099-01-10 22:59 UTC = 2099-01-10 23:59 in Berlin: the 10th is still today, the 11th is tomorrow.
    const winterBefore = await ctx(superAdmin, new Date('2099-01-10T22:59:00Z'));
    expect(row(await approveGoLive(winterBefore, u, { rows: ['media'], effectiveDate: '2099-01-11' }), 'media')).toMatchObject({
      stage: 'TEST',
      pendingGoLive: { effectiveDate: '2099-01-11' },
    });
    expect(row(await approveGoLive(winterBefore, u, { rows: ['reports'], effectiveDate: '2099-01-10' }), 'reports').stage).toBe(
      'PRODUCTION',
    );
    // 2099-07-10 22:30 UTC = 2099-07-11 00:30 in Berlin (summer time).
    const summer = await ctx(superAdmin, new Date('2099-07-10T22:30:00Z'));
    expect(await fails(approveGoLive(summer, u, { rows: ['training'], effectiveDate: '2099-07-10' }))).toBe('VALIDATION_ERROR');
    expect(row(await approveGoLive(summer, u, { rows: ['training'], effectiveDate: '2099-07-11' }), 'training').stage).toBe('PRODUCTION');
  });
});

// ── Archived units ───────────────────────────────────────────────────────────

describe('an archived unit', () => {
  let runIds: string[] = [];
  beforeAll(async () => {
    const admin = await ctx(superAdmin);
    await setModuleRowStage(admin, U.ARCH, 'complaints', { from: 'OFF', to: 'TEST' });
    await setModuleRowStage(admin, U.ARCH, 'max', { from: 'OFF', to: 'TEST' });
    const unit = await approveGoLive(admin, U.ARCH, {
      rows: ['complaints'],
      effectiveDate: '2099-10-01',
      parallelRun: { legacySystem: 'Alt', plannedEndOn: '2099-10-31' },
    });
    runIds = row(unit, 'complaints').parallelRun?.runIds ?? [];
    await system((tx) => tx.unit.update({ where: { id: U.ARCH }, data: { status: 'ARCHIVED' } }));
  });

  it('cannot be edited, switched or approved; it shows as archived and leaves the rollout', async () => {
    const admin = await ctx(superAdmin);
    const unit = await getUnit(admin, U.ARCH);
    expect(unit.status).toBe('ARCHIVED');
    expect(await fails(updateUnit(admin, U.ARCH, { version: unit.version, name: 'x' }))).toBe('INVALID_STATE');
    expect(await fails(setModuleRowStage(admin, U.ARCH, 'max', { from: 'TEST', to: 'PILOT' }))).toBe('INVALID_STATE');
    expect(await fails(approveGoLive(admin, U.ARCH, { rows: ['max'], effectiveDate: '2099-10-01' }))).toBe('INVALID_STATE');
    expect((await rollout(admin)).units.map((u) => u.id)).not.toContain(U.ARCH);
  });

  // KNOWN-ISSUE: a parallel run of an archived unit can still be ended
  it.fails('its parallel run cannot be ended (INVALID_STATE)', async () => {
    expect(await fails(endParallelRuns(await ctx(superAdmin), U.ARCH, { runIds, endedOn: '2099-10-05', reason: 'x' }))).toBe(
      'INVALID_STATE',
    );
  });
});
