// Review 10 probes (`docs/reviews/2026-12-18-review-10-probes/`), entered as tests by the fix round's part 0 (review 10 decision 11).
// A probe that shows a defect is marked `it.fails` until its fix; a fix removes the mark.
// Review 10, probes of file R-locks (temporary; the lead reviewer reruns and removes them): the person's lock order of
// review 09 (F-09, decision 7: lowest id first) where a representation is closed after the person is locked.
// P10-LR (the rights page ending a principal's last role against "deactivate now", the substitute's id lower), P10-LG
// (the same in changeHotelDirector and setGroupManager around endWhereGone), P10-SP (the substitute picker cuts its own
// list at 30 before asking worksIn). Each pair is played with the hold (`holdThen`): the holder takes the lock the
// call needs second, the call is seen waiting, then the holder takes the one the call holds, in the order the other
// writer uses. Each probe states the correct behaviour (no deadlock, 40P01), so it fails where the defect exists; the
// control (the id order of the review 09 fix tests) passes. One observation line each (PROBE_LOG=1). Hotels YCG
// (P10-LR), YCH (P10-SP), YEA and YEB (P10-LG, changeHotelDirector), YEC (P10-LG, setGroupManager). P10-SP runs last.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  changeHotelDirector,
  clearGrantCache,
  createDepartment,
  createEmployee,
  deactivateNow,
  disconnectDb,
  endRoleAssignment,
  newId,
  setGroupManager,
  setUnitDepartment,
  substituteCandidates,
  type CreateEmployeeInput,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { holdLine, holdThen, isDatabaseError } from '../src/testing/hold';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => {
  if (error instanceof AppError) {
    const details = error.details?.map((d) => `${d.field}.${d.code}`).join(',');
    return details ? `${error.code}:${details}` : error.code;
  }
  const e = error as { name?: string; code?: string; message?: string };
  const db = e.message?.match(/Code: `(\w+)`. Message: `([^`]*)`/);
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : (e.message ?? String(error)).replace(/\s+/g, ' ').slice(0, 200)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const fresh = () => ({ stepUpAt: new Date() });
const tag = Date.now().toString(36).slice(-5);
const day = dayFromToday;
const REASON = 'Review 10 probe';
const LOCK_USER = 'SELECT 1 AS locked FROM users WHERE id = $1 FOR NO KEY UPDATE';

let unitG: string; // YCG
let unitH: string; // YCH
let depG: string;
let depH: string;
let functionId: string;
let superAdmin: string;
let counter = 0;
let depCounter = 0;
const sa = () => as(superAdmin);
const person = (unitId: string, dep: string): CreateEmployeeInput => ({
  employeeNumber: `ZR10L-${tag}-${(counter += 1)}`,
  firstName: 'Probe',
  lastName: `Zehn L ${counter}`,
  email: `zr10l-${newId()}@example.test`,
  phone: '+49 331 555 1011',
  entryDate: day(-200),
  unitId,
  unitDepartmentId: dep,
  functionValueId: functionId,
});
async function department(unitId: string): Promise<string> {
  depCounter += 1;
  const made = await createDepartment(await sa(), newId(), {
    code: `Z10L${depCounter}${tag}`.toUpperCase().slice(0, 10),
    name: `Abteilung Z10L ${depCounter} ${tag}`,
  });
  const row = await setUnitDepartment(await sa(), unitId, made.id, true);
  if (!row.inUnit?.unitDepartmentId) throw new Error('setup: department not switched on');
  return row.inUnit.unitDepartmentId;
}
/** An employee of the hotel with an account (EMP there). */
async function employeeWithAccount(unitId: string, dep: string) {
  const made = await createEmployee(await sa(), newId(), person(unitId, dep));
  const userId = await createUser();
  await assignRole(userId, 'EMP', unitId);
  await system((tx) => tx.user.update({ where: { id: userId }, data: { employeeId: made.id } }));
  clearGrantCache();
  return { id: made.id, userId };
}
const employeeVersion = async (id: string) =>
  (await system((tx) => tx.employee.findUniqueOrThrow({ where: { id }, select: { version: true } }))).version;
/** S stands in for P in the hotel, running now. */
const standIn = (unitId: string, principal: string, substitute: string) => {
  const now = Date.now();
  return system((tx) =>
    tx.representation.create({
      data: {
        id: newId(),
        unitId,
        principalUserId: principal,
        substituteUserId: substitute,
        startsAt: new Date(now - 60_000),
        endsAt: new Date(now + 86_400_000),
        status: 'ACTIVE',
        activatedAt: new Date(now - 60_000),
      },
    }),
  );
};
const repStatus = async (id: string) =>
  (await system((tx) => tx.representation.findUniqueOrThrow({ where: { id }, select: { status: true } }))).status;
const lifecycleOf = async (id: string) =>
  (await system((tx) => tx.employee.findUniqueOrThrow({ where: { id }, select: { lifecycleStatus: true } }))).lifecycleStatus;
/** A substitute made before the principal has the lower id (UUIDv7); after, the higher. */
const order = (principal: string, substitute: string) => (substitute < principal ? 'S < P' : 'P < S');

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  unitG = await createUnit('YCG');
  unitH = await createUnit('YCH');
  clearGrantCache();
  depG = await department(unitG);
  depH = await department(unitH);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

// ── P10-LR ───────────────────────────────────────────────────────────────

describe('P10-LR the rights page ending the principal\'s last role against "deactivate now", the substitute\'s id lower', () => {
  // (1) The call is "deactivate now" of P (lockPersonAndSubstitutes: lowest id first); the holder plays the rights
  // page's endRoleAssignment (lockPerson(P), then close() locks S): P's account, then S's. As P9-LD.
  /** P (employee with an account, EMP in YCG) and S (EMP in YCG), made in the order asked; S stands in for P. */
  const pair = async (substituteFirst: boolean) => {
    let s = '';
    if (substituteFirst) s = await createUser();
    const p = await employeeWithAccount(unitG, depG);
    if (!substituteFirst) s = await createUser();
    await assignRole(s, 'EMP', unitG);
    clearGrantCache();
    const rep = await standIn(unitG, p.userId, s);
    return { p, s, rep: rep.id };
  };
  it("P10-LR (1) control: P < S (the fix tests' order); deactivateNow(P) against the holder taking P, then S", async () => {
    const ctx = await sa();
    const c = await pair(false);
    const control = await holdThen(
      [LOCK_USER, [c.p.userId]],
      async () => deactivateNow(ctx, c.p.id, { version: await employeeVersion(c.p.id), reason: REASON }),
      [LOCK_USER, [c.s]],
    );
    const obs = `ids ${order(c.p.userId, c.s)} | ${holdLine(control)} employee=${await lifecycleOf(c.p.id)} representation=${await repStatus(c.rep)}`;
    out(`P10-LR (1) control ${obs}`);
    expect(c.p.userId < c.s && control.waited && control.call === 'ok' && !isDatabaseError(control.second), `control ${obs}`).toBe(true);
  }, 90_000);

  it.fails(
    "P10-LR (1) S < P; the holder (rights page order) takes P's account, deactivateNow(P) takes S and waits for P, the holder takes S",
    async () => {
      const ctx = await sa();
      const d = await pair(true);
      const version = await employeeVersion(d.p.id);
      const probe = await holdThen([LOCK_USER, [d.p.userId]], () => deactivateNow(ctx, d.p.id, { version, reason: REASON }), [
        LOCK_USER,
        [d.s],
      ]);
      const obs = `ids ${order(d.p.userId, d.s)} | ${holdLine(probe)} employee=${await lifecycleOf(d.p.id)} representation=${await repStatus(d.rep)}`;
      out(`P10-LR (1) probe ${obs}`);
      expect(d.s < d.p.userId && probe.waited, `control (set-up) ${obs}`).toBe(true);
      expect({ call: isDatabaseError(probe.call), holder: isDatabaseError(probe.second) }, `P10-LR ${obs}`).toEqual({
        call: false,
        holder: false,
      });
    },
    90_000,
  );

  // (2) The call is endRoleAssignment of P's last role in YCG (lockPerson(P), then close() locks S); the holder plays
  // "deactivate now" (lowest id first).
  /** P and S (EMP in YCG, accounts only), made in the order asked; S stands in for P; P's EMP assignment there. */
  const rolePair = async (substituteFirst: boolean) => {
    let s = '';
    if (substituteFirst) s = await createUser();
    const p = await createUser();
    if (!substituteFirst) s = await createUser();
    await assignRole(p, 'EMP', unitG);
    await assignRole(s, 'EMP', unitG);
    clearGrantCache();
    const rep = await standIn(unitG, p, s);
    const assignment = await system((tx) =>
      tx.roleAssignment.findFirstOrThrow({ where: { userId: p, scopeUnitId: unitG }, select: { id: true } }),
    );
    return { p, s, rep: rep.id, assignmentId: assignment.id };
  };
  it("P10-LR (2) control: P < S; endRoleAssignment(P) against the holder taking P, then S (deactivation's order)", async () => {
    const ctx = await sa();
    const c = await rolePair(false);
    const control = await holdThen([LOCK_USER, [c.p]], () => endRoleAssignment(ctx, c.p, c.assignmentId, { reason: REASON }), [
      LOCK_USER,
      [c.s],
    ]);
    const obs = `ids ${order(c.p, c.s)} | ${holdLine(control)} representation=${await repStatus(c.rep)}`;
    out(`P10-LR (2) control ${obs}`);
    expect(c.p < c.s && control.waited && control.call === 'ok' && !isDatabaseError(control.second), `control ${obs}`).toBe(true);
  }, 90_000);

  it.fails(
    "P10-LR (2) S < P; the holder (deactivation's order) takes S, endRoleAssignment(P) locks P and waits for S in close(), the holder takes P",
    async () => {
      const ctx = await sa();
      const d = await rolePair(true);
      const probe = await holdThen([LOCK_USER, [d.s]], () => endRoleAssignment(ctx, d.p, d.assignmentId, { reason: REASON }), [
        LOCK_USER,
        [d.p],
      ]);
      const obs = `ids ${order(d.p, d.s)} | ${holdLine(probe)} representation=${await repStatus(d.rep)}`;
      out(`P10-LR (2) probe ${obs}`);
      expect(d.s < d.p && probe.waited, `control (set-up) ${obs}`).toBe(true);
      expect({ call: isDatabaseError(probe.call), holder: isDatabaseError(probe.second) }, `P10-LR ${obs}`).toEqual({
        call: false,
        holder: false,
      });
    },
    90_000,
  );
});

// ── P10-LG ───────────────────────────────────────────────────────────────

describe('P10-LG the same order in changeHotelDirector and setGroupManager around endWhereGone', () => {
  /** A hotel whose director D (LA, D's only role there) has S standing in; T is named next. Made in the order asked. */
  const hotelWithDirector = async (code: string, substituteFirst: boolean) => {
    const unitId = await createUnit(code);
    let s = '';
    if (substituteFirst) s = await createUser();
    const d = await createUser();
    if (!substituteFirst) s = await createUser();
    const t = await createUser();
    await assignRole(d, 'LA', unitId);
    await assignRole(s, 'EMP', unitId);
    clearGrantCache();
    const rep = await standIn(unitId, d, s);
    return { unitId, d, s, t, rep: rep.id };
  };
  /** The holder plays "deactivate" of D: the lower of D and S first, then the other. */
  const deactivationOrder = (d: string, s: string): [string, string] => (d < s ? [d, s] : [s, d]);

  it('P10-LG (director) control: D < S; changeHotelDirector(T) against the holder taking D, then S', async () => {
    const c = await hotelWithDirector('YEA', false);
    const ctx = await sa();
    const [first, second] = deactivationOrder(c.d, c.s);
    const control = await holdThen(
      [LOCK_USER, [first]],
      () => changeHotelDirector(ctx, fresh(), c.unitId, { userId: c.t, acting: false }),
      [LOCK_USER, [second]],
    );
    const obs = `ids ${c.s < c.d ? 'S < D' : 'D < S'} (T ${c.t < c.d ? '< D' : '> D'}) | holder ${first === c.d ? 'D then S' : 'S then D'} | ${holdLine(control)} representation=${await repStatus(c.rep)}`;
    out(`P10-LG (director) control ${obs}`);
    expect(c.d < c.s && control.waited && control.call === 'ok' && !isDatabaseError(control.second), `control ${obs}`).toBe(true);
  }, 90_000);

  it.fails(
    "P10-LG (director) S < D; the holder takes S, changeHotelDirector(T) locks D and T, ends D's role and waits for S in close(), the holder takes D",
    async () => {
      const p = await hotelWithDirector('YEB', true);
      const ctx = await sa();
      const [first, second] = deactivationOrder(p.d, p.s);
      const probe = await holdThen(
        [LOCK_USER, [first]],
        () => changeHotelDirector(ctx, fresh(), p.unitId, { userId: p.t, acting: false }),
        [LOCK_USER, [second]],
      );
      const obs = `ids ${p.s < p.d ? 'S < D' : 'D < S'} | holder ${first === p.d ? 'D then S' : 'S then D'} | ${holdLine(probe)} representation=${await repStatus(p.rep)}`;
      out(`P10-LG (director) probe ${obs}`);
      expect(p.s < p.d && probe.waited, `control (set-up) ${obs}`).toBe(true);
      expect({ call: isDatabaseError(probe.call), holder: isDatabaseError(probe.second) }, `P10-LG ${obs}`).toEqual({
        call: false,
        holder: false,
      });
    },
    90_000,
  );

  /** G group manager of YEC and YCG (setGroupManager), S (EMP in YEC) stands in for G in YEC. Made in the order asked. */
  let unitX = '';
  const manager = async (substituteFirst: boolean) => {
    if (!unitX) {
      unitX = await createUnit('YEC');
      clearGrantCache();
    }
    let s = '';
    if (substituteFirst) s = await createUser();
    const g = await createUser();
    if (!substituteFirst) s = await createUser();
    await assignRole(s, 'EMP', unitX);
    clearGrantCache();
    const made = await answer(setGroupManager(await sa(), fresh(), g, { allHotels: false, unitIds: [unitX, unitG] }));
    clearGrantCache();
    const rep = await standIn(unitX, g, s);
    return { g, s, rep: rep.id, made };
  };
  it('P10-LG (group manager) control: G < S; setGroupManager(G, [YCG]) ends YEC, against the holder taking G, then S', async () => {
    const c = await manager(false);
    const ctx = await sa();
    const control = await holdThen([LOCK_USER, [c.g]], () => setGroupManager(ctx, fresh(), c.g, { allHotels: false, unitIds: [unitG] }), [
      LOCK_USER,
      [c.s],
    ]);
    const obs = `set-up setGroupManager([YEC, YCG])=${c.made} | ids ${c.s < c.g ? 'S < G' : 'G < S'} | holder G then S | ${holdLine(control)} representation=${await repStatus(c.rep)}`;
    out(`P10-LG (group manager) control ${obs}`);
    expect(
      c.made === 'ok' && c.g < c.s && control.waited && control.call === 'ok' && !isDatabaseError(control.second),
      `control ${obs}`,
    ).toBe(true);
  }, 90_000);

  it.fails(
    'P10-LG (group manager) S < G; the holder takes S, setGroupManager(G, [YCG]) locks G and waits for S in close(), the holder takes G',
    async () => {
      const p = await manager(true);
      const ctx = await sa();
      const probe = await holdThen([LOCK_USER, [p.s]], () => setGroupManager(ctx, fresh(), p.g, { allHotels: false, unitIds: [unitG] }), [
        LOCK_USER,
        [p.g],
      ]);
      const obs = `set-up setGroupManager([YEC, YCG])=${p.made} | ids ${p.s < p.g ? 'S < G' : 'G < S'} | holder S then G | ${holdLine(probe)} representation=${await repStatus(p.rep)}`;
      out(`P10-LG (group manager) probe ${obs}`);
      expect(p.made === 'ok' && p.s < p.g && probe.waited, `control (set-up) ${obs}`).toBe(true);
      expect({ call: isDatabaseError(probe.call), holder: isDatabaseError(probe.second) }, `P10-LG ${obs}`).toEqual({
        call: false,
        holder: false,
      });
    },
    90_000,
  );
});

// ── P10-SP ───────────────────────────────────────────────────────────────

describe('P10-SP the substitute picker cuts its own list at 30 before asking worksIn; planned roles count', () => {
  const planned = async (from: number, to: number) => {
    for (let i = from; i <= to; i += 1) {
      const u = await createUser();
      // A role in YCH that starts in 30 days: counted by the picker's query (openAssignment), refused by worksIn today.
      await assignRole(u, 'EMP', unitH, { validFrom: new Date(Date.now() + 30 * 86_400_000) });
      await system((tx) => tx.user.update({ where: { id: u }, data: { displayName: `Aa ${String(i).padStart(2, '0')} ${tag}` } }));
    }
    clearGrantCache();
  };
  let p: { id: string; userId: string };
  let c = '';
  const cName = `Zz Kollegin ${tag}`;
  const planners = (list: { name: string }[]) => list.filter((r) => r.name.startsWith('Aa ')).length;
  it('P10-SP control: P and colleague C ("Zz …") in YCH; 5 accounts "Aa 01" … "Aa 05" with a role there planned in 30 days', async () => {
    p = await employeeWithAccount(unitH, depH);
    c = await createUser();
    await assignRole(c, 'EMP', unitH);
    await system((tx) => tx.user.update({ where: { id: c }, data: { displayName: cName } }));
    await planned(1, 5);
    const few = await substituteCandidates(await sa(), p.id, null);
    const obs = `control (5 planned): ${few.length} offered, C among them=${few.some((r) => r.userId === c)}, planned offered=${planners(few)}, first=${few[0]?.name}`;
    out(`P10-SP control ${obs}`);
    expect(few.some((r) => r.userId === c) && planners(few) === 0, `control ${obs}`).toBe(true);
  }, 60_000);

  it.fails(
    'P10-SP the same with 31 such accounts, all sorted before C: C is still offered',
    async () => {
      await planned(6, 31);
      const many = await substituteCandidates(await sa(), p.id, null);
      const searched = await substituteCandidates(await sa(), p.id, cName);
      const obs = `probe (31 planned): ${many.length} offered, C among them=${many.some((r) => r.userId === c)}, planned offered=${planners(many)}, first=${many[0]?.name} last=${many.at(-1)?.name} | search "${cName}": C among them=${searched.some((r) => r.userId === c)}`;
      out(`P10-SP probe ${obs}`);
      expect(
        searched.some((r) => r.userId === c),
        `control (search) ${obs}`,
      ).toBe(true);
      expect(
        many.some((r) => r.userId === c),
        `P10-SP ${obs}`,
      ).toBe(true);
    },
    120_000,
  );
});
