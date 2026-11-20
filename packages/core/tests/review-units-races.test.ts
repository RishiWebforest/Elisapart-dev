// Review of the units module (20 Nov 2026), finding U3: stage and version checks read, then write
// without a condition. Each race is forced deterministically: a separate transaction holds a row
// lock, both calls read (plain reads don't wait), both then wait on the lock at their write; the
// test waits until PostgreSQL reports both waiting, then releases the lock. A test marked `it.fails`
// asserts the correct behaviour and fails today because of the defect named in the line above it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  activateDueGoLives,
  approveGoLive,
  buildAuthContext,
  disconnectDb,
  getUnit,
  isAppError,
  newId,
  setModuleRowStage,
  updateUnit,
  type Tx,
} from '../src';
import { assignRole, createUnit, createUser, system } from './helpers';

const ctx = (userId: string) => buildAuthContext(userId);

type Outcome = { ok: true } | { ok: false; code: string };

async function lockWaiters(): Promise<number> {
  const rows = await system(
    (tx) =>
      tx.$queryRaw<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
  );
  return rows[0]?.n ?? 0;
}

async function untilWaiting(n: number, settled: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    if ((await lockWaiters()) >= n) return;
    if (settled()) return; // the call finished without waiting (a fix that refuses early)
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`expected ${n} transactions waiting for a lock`);
}

/** Runs the calls one after another until each waits on the lock `hold` takes, then releases it. */
async function interleave(hold: (tx: Tx) => Promise<unknown>, calls: (() => Promise<unknown>)[]): Promise<Outcome[]> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let locked!: () => void;
  const isLocked = new Promise<void>((resolve) => (locked = resolve));
  const holder = system(async (tx) => {
    await hold(tx);
    locked();
    await gate;
  });
  await isLocked;
  const results: Promise<Outcome>[] = [];
  try {
    for (const [i, call] of calls.entries()) {
      let done = false;
      results.push(
        call().then(
          (): Outcome => ((done = true), { ok: true }),
          (e: unknown): Outcome => (
            (done = true),
            { ok: false, code: isAppError(e) ? e.code : `NOT_APP_ERROR: ${String(e).slice(0, 120)}` }
          ),
        ),
      );
      await untilWaiting(i + 1, () => done);
    }
  } finally {
    release();
    await holder;
  }
  return Promise.all(results);
}

const lockModule = (unitId: string, module: string) => (tx: Tx) =>
  tx.$queryRaw`SELECT id FROM unit_modules WHERE unit_id = ${unitId}::uuid AND module = ${module}::module_key FOR UPDATE`;
const lockUnit = (unitId: string) => (tx: Tx) => tx.$queryRaw`SELECT id FROM units WHERE id = ${unitId}::uuid FOR UPDATE`;

let unitA: string;
let unitB: string;
let unitC: string;
let unitD: string;
let unitE: string;
let superAdmin: string;

beforeAll(async () => {
  unitA = await createUnit('QAA');
  unitB = await createUnit('QBB');
  // Every real unit has a branding row (bootstrap, createHotel); the factory makes none.
  await system((tx) => tx.unitBranding.create({ data: { id: newId(), unitId: unitB, displayName: 'Test QBB' } }));
  unitC = await createUnit('QCC');
  unitD = await createUnit('QDD');
  unitE = await createUnit('QEE');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
});

afterAll(async () => {
  // The go-live job works on every hotel in the shared test database, and units-admin.test.ts counts
  // what it activates: leave no approval of this file's hotels waiting.
  await system((tx) =>
    tx.unitModule.updateMany({
      where: {
        unitId: { in: [unitA, unitB, unitC, unitD, unitE].filter(Boolean) },
        stage: { not: 'PRODUCTION' },
        currentGoLiveId: { not: null },
      },
      data: { currentGoLiveId: null },
    }),
  );
  await disconnectDb();
});

describe('U3: concurrent changes', () => {
  // KNOWN-ISSUE: two stage changes with the same "from" both succeed
  it.fails('U3a: two TEST → PILOT changes with the same "from": one succeeds, the other answers VERSION_CONFLICT', async () => {
    await setModuleRowStage(await ctx(superAdmin), unitA, 'max', { from: 'OFF', to: 'TEST' });
    const outcomes = await interleave(lockModule(unitA, 'max'), [
      async () => setModuleRowStage(await ctx(superAdmin), unitA, 'max', { from: 'TEST', to: 'PILOT' }),
      async () => setModuleRowStage(await ctx(superAdmin), unitA, 'max', { from: 'TEST', to: 'OFF', reason: 'Second person' }),
    ]);
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(outcomes.find((o) => !o.ok)).toEqual({ ok: false, code: 'VERSION_CONFLICT' });
  });

  // KNOWN-ISSUE: two edits with the same version both succeed; the first is silently overwritten
  it.fails('U3b: two edits with the same version: one succeeds, the other answers VERSION_CONFLICT', async () => {
    const { version } = await getUnit(await ctx(superAdmin), unitB);
    const outcomes = await interleave(lockUnit(unitB), [
      async () => updateUnit(await ctx(superAdmin), unitB, { version, name: 'Test QBB first' }),
      async () => updateUnit(await ctx(superAdmin), unitB, { version, name: 'Test QBB second' }),
    ]);
    const after = await getUnit(await ctx(superAdmin), unitB);
    // Correct: the version moved by exactly one (only one edit applied).
    expect(after.version).toBe(version + 1);
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(outcomes.find((o) => !o.ok)).toEqual({ ok: false, code: 'VERSION_CONFLICT' });
  });

  // KNOWN-ISSUE: two first switch-ons of a row without module rows collide on the unique index (500)
  it.fails(
    'U3c: two OFF → TEST on a row without rows: one succeeds, the other answers VERSION_CONFLICT (not a database error)',
    async () => {
      // The insert's foreign key check on units waits for the lock on the unit row.
      const outcomes = await interleave(lockUnit(unitC), [
        async () => setModuleRowStage(await ctx(superAdmin), unitC, 'media', { from: 'OFF', to: 'TEST' }),
        async () => setModuleRowStage(await ctx(superAdmin), unitC, 'media', { from: 'OFF', to: 'TEST' }),
      ]);
      expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
      expect(outcomes.find((o) => !o.ok)).toEqual({ ok: false, code: 'VERSION_CONFLICT' });
    },
  );

  // KNOWN-ISSUE: the go-live job switches a module that is OFF but still has an approval to PRODUCTION
  it.fails('U3d (fixture): the job leaves a module that is OFF in OFF, even if it still points to an approval', async () => {
    const admin = await ctx(superAdmin);
    await setModuleRowStage(admin, unitD, 'technology', { from: 'OFF', to: 'TEST' });
    await approveGoLive(admin, unitD, { rows: ['technology'], effectiveDate: '2099-08-01' });
    // The state the race below produces, set directly.
    await system((tx) => tx.unitModule.updateMany({ where: { unitId: unitD, module: 'technology' }, data: { stage: 'OFF' } }));
    await activateDueGoLives(new Date('2099-08-01T08:00:00Z'));
    const state = await system((tx) => tx.unitModule.findFirstOrThrow({ where: { unitId: unitD, module: 'technology' } }));
    expect(state.stage).toBe('OFF');
  });

  // KNOWN-ISSUE: switching off and approving at the same time leaves an OFF module with an approval, which the job then puts live
  it.fails(
    'U3d (race): switching off and approving at the same time: one is refused, and the module does not go live while off',
    async () => {
      const admin = await ctx(superAdmin);
      await setModuleRowStage(admin, unitE, 'technology', { from: 'OFF', to: 'TEST' });
      const outcomes = await interleave(lockModule(unitE, 'technology'), [
        async () => setModuleRowStage(await ctx(superAdmin), unitE, 'technology', { from: 'TEST', to: 'OFF', reason: 'Not now' }),
        async () => approveGoLive(await ctx(superAdmin), unitE, { rows: ['technology'], effectiveDate: '2099-08-02' }),
      ]);
      const switchedOff = outcomes[0]?.ok === true;
      await activateDueGoLives(new Date('2099-08-02T08:00:00Z'));
      const state = await system((tx) => tx.unitModule.findFirstOrThrow({ where: { unitId: unitE, module: 'technology' } }));
      expect({ succeeded: outcomes.filter((o) => o.ok).length, liveWhileSwitchedOff: switchedOff && state.stage === 'PRODUCTION' }).toEqual(
        {
          succeeded: 1,
          liveWhileSwitchedOff: false,
        },
      );
    },
  );
});
