// Review 03 (25 Nov 2026): the fix round for review 02 (portal commits ae44f87, 3baec52, 74eb73d),
// checked beyond its own tests (review-02.test.ts): sequences and same-moment cases next to the ones
// that were fixed. A test marked `it.fails` asserts the correct behaviour and fails today because of
// the defect named in the KNOWN-ISSUE line above it (docs/KNOWN-ISSUES.md, "Review 03").
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  adminEndAllSessions,
  AppError,
  approveGoLive,
  assignRole as grantRole,
  authenticateSession,
  buildAuthContext,
  changeHotelDirector,
  changePassword,
  changeProfile,
  clearGrantCache,
  createRole,
  deactivateRole,
  disconnectDb,
  endParallelRuns,
  endRoleAssignment,
  newId,
  setGroupManager,
  setModuleRowStage,
  signInWithPassword,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { assignRole, createUnit, createUser, createUserWithPassword, dayFromToday, system } from './helpers';

const PASSWORD = 'correct horse battery';
const client = { ip: '203.0.113.78', userAgent: 'Mozilla/5.0 (Macintosh) Chrome/140.0' };
const DAY = 86_400_000;
const day = dayFromToday;
const fresh = () => ({ stepUpAt: new Date() });
const stale = { stepUpAt: null };
const code = (error: unknown) =>
  error instanceof AppError
    ? error.code
    : `non-app-error: ${String((error as { code?: unknown }).code ?? '')} ${String(error).replace(/\s+/g, ' ').slice(-150)}`;
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const databaseErrors = (answers: string[]) => answers.filter((a) => a.startsWith('non-app-error'));

let unitA: string;
let unitB: string;
let unitC: string;
let superAdmin: string;
const roleIds = new Map<string, string>();
const role = (key: string) => roleIds.get(key) as string;
const sa = () => buildAuthContext(superAdmin);

beforeAll(async () => {
  unitA = await createUnit('RFA');
  unitB = await createUnit('RFB');
  unitC = await createUnit('RFC');
  for (const r of await system((tx) => tx.role.findMany({ select: { id: true, key: true } }))) roleIds.set(r.key, r.id);
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  // A second lasting Super Admin, so the last-Super-Admin rule never decides a test here.
  await assignRole(await createUser(), 'SA');
});

beforeEach(() => clearGrantCache());

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

/** Assignments of a person that count at `at`: started, not run out, not ended. */
async function profilesAt(userId: string, at: Date): Promise<string[]> {
  const rows = await system((tx) =>
    tx.roleAssignment.findMany({
      where: {
        userId,
        validFrom: { lte: at },
        AND: [{ OR: [{ validTo: null }, { validTo: { gt: at } }] }, { OR: [{ endedAt: null }, { endedAt: { gt: at } }] }],
      },
      select: { role: { select: { key: true } } },
    }),
  );
  return rows.map((row) => row.role.key).sort();
}

describe('review 03, the fix for review 02 F-05: one profile after a change of profile', () => {
  it('a second change of the same role, from an earlier day than a change already planned, never leaves two profiles', async () => {
    const person = await createUser();
    const first = await grantRole(await sa(), stale, person, newId(), { roleId: role('EMP'), scopeType: 'UNIT', scopeUnitId: unitA });
    await changeProfile(await sa(), fresh(), person, { fromAssignmentId: first.id, roleId: role('DH'), effectiveFrom: day(7) });
    await answer(changeProfile(await sa(), fresh(), person, { fromAssignmentId: first.id, roleId: role('LA'), effectiveFrom: day(2) }));
    expect(await profilesAt(person, new Date(Date.now() + 10 * DAY))).toHaveLength(1);
  });

  it('control: a change from today, then a second change of the same (now ended) role, is refused', async () => {
    const person = await createUser();
    const first = await grantRole(await sa(), stale, person, newId(), { roleId: role('EMP'), scopeType: 'UNIT', scopeUnitId: unitA });
    await changeProfile(await sa(), fresh(), person, { fromAssignmentId: first.id, roleId: role('DH') });
    expect(await answer(changeProfile(await sa(), fresh(), person, { fromAssignmentId: first.id, roleId: role('LA') }))).toBe(
      'INVALID_STATE',
    );
    expect(await profilesAt(person, new Date(Date.now() + 10 * DAY))).toEqual(['DH']);
  });
});

describe('review 03, the person lock of review 02 F-05 and F-06: no database error where two changes meet', () => {
  const ROUNDS = 6;

  it("two Super Admins end each other's role at the same moment", async () => {
    const failures: string[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const [a, b] = [await createUser(), await createUser()];
      await assignRole(a, 'SA');
      await assignRole(b, 'SA');
      const rows = await system((tx) =>
        tx.roleAssignment.findMany({ where: { userId: { in: [a, b] } }, select: { id: true, userId: true } }),
      );
      const of = (userId: string) => rows.find((row) => row.userId === userId)?.id as string;
      clearGrantCache();
      const [asA, asB] = [await buildAuthContext(a), await buildAuthContext(b)];
      const answers = await Promise.all([
        answer(endRoleAssignment(asA, b, of(b), { reason: 'review 03' })),
        answer(endRoleAssignment(asB, a, of(a), { reason: 'review 03' })),
      ]);
      failures.push(...databaseErrors(answers).map((a_) => `round ${round}: ${a_}`));
    }
    expect(failures).toEqual([]);
  }, 60_000);

  it('a hotel director is named "acting" while the same person\'s director role is ended', async () => {
    const failures: string[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      // One code per round, from a prefix no other test file uses (AGENT.md §6: hotel codes are unique
      // across all test files). The codes were drawn at random before and now and then hit another file's.
      const hotel = await createUnit(`XR${String.fromCharCode(65 + round)}`);
      clearGrantCache();
      const director = await createUser();
      const started = await changeHotelDirector(await sa(), fresh(), hotel, { userId: director, acting: false });
      const [one, two] = [await sa(), await sa()];
      const answers = await Promise.all([
        answer(changeHotelDirector(one, fresh(), hotel, { userId: director, acting: true })),
        answer(endRoleAssignment(two, director, started.started.id, { reason: 'review 03' })),
      ]);
      failures.push(...databaseErrors(answers).map((a_) => `round ${round}: ${a_}`));
    }
    expect(failures).toEqual([]);
  }, 60_000);

  it('a custom role is deactivated while it is given to someone: never an inactive role with a holder who has no end', async () => {
    const broken: string[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const id = newId();
      await createRole(await sa(), id, {
        name: `R03 Rolle ${id.slice(-8)}`,
        basedOnRoleId: role('AST'),
        permissionKeys: ['technology.ticket_view'],
      });
      const person = await createUser();
      await assignRole(person, 'EMP', unitA);
      const [one, two] = [await sa(), await sa()];
      const answers = await Promise.all([
        answer(deactivateRole(one, id)),
        answer(grantRole(two, stale, person, newId(), { roleId: id, scopeType: 'UNIT', scopeUnitId: unitA })),
      ]);
      const state = await system(async (tx) => ({
        active: (await tx.role.findUniqueOrThrow({ where: { id } })).active,
        holders: await tx.roleAssignment.count({ where: { roleId: id, endedAt: null, validTo: null } }),
      }));
      if (!state.active && state.holders > 0) broken.push(`round ${round}: ${answers.join()}`);
      expect(databaseErrors(answers)).toEqual([]);
    }
    expect(broken).toEqual([]);
  }, 60_000);

  it('"Edit hotel set" for one group manager twice at the same moment: the person ends with exactly one of the two sets', async () => {
    const broken: string[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const person = await createUser();
      await setGroupManager(await sa(), fresh(), person, { unitIds: [unitA], allHotels: false, reason: 'review 03' });
      const [one, two] = [await sa(), await sa()];
      const answers = await Promise.all([
        answer(setGroupManager(one, fresh(), person, { unitIds: [unitB], allHotels: false, reason: 'review 03' })),
        answer(setGroupManager(two, fresh(), person, { unitIds: [unitC], allHotels: false, reason: 'review 03' })),
      ]);
      const held = await system((tx) =>
        tx.roleAssignment.findMany({
          where: { userId: person, roleId: role('GROUP_MANAGER'), endedAt: null },
          select: { scopeUnitId: true },
        }),
      );
      if (held.length !== 1) broken.push(`round ${round}: ${answers.join()} → ${held.length} hotels`);
      expect(databaseErrors(answers)).toEqual([]);
    }
    expect(broken).toEqual([]);
  }, 60_000);
});

describe('review 03, the session lock of review 02 F-02 (rule T-5)', () => {
  async function twoSessions() {
    const user = await createUserWithPassword(PASSWORD);
    await assignRole(user.id, 'EMP', unitA);
    const first = await signInWithPassword({ email: user.email, password: PASSWORD, client });
    const second = await signInWithPassword({ email: user.email, password: PASSWORD, client });
    return { ...user, states: [await authenticateSession(first.sessionToken), await authenticateSession(second.sessionToken)] as const };
  }

  it('the password is changed in two windows at the same moment with the same current password: one counts, the other is told it is wrong', async () => {
    const outcomes: string[] = [];
    for (let round = 0; round < 4; round += 1) {
      const user = await twoSessions();
      const answers = await Promise.all(
        user.states.map((state, index) =>
          answer(
            changePassword(
              state,
              {
                currentPassword: PASSWORD,
                password: `a new long password ${round} ${index}`,
                passwordRepeat: `a new long password ${round} ${index}`,
              },
              client,
            ),
          ),
        ),
      );
      outcomes.push(answers.slice().sort().join('+'));
    }
    expect(outcomes.filter((o) => o.includes('non-app-error') || o === 'ok+ok')).toEqual([]);
  }, 120_000);

  it('the password is changed while an admin ends all sessions of the person: never a database error', async () => {
    const failures: string[] = [];
    for (let round = 0; round < 5; round += 1) {
      const user = await twoSessions();
      const answers = await Promise.all([
        answer(
          changePassword(
            user.states[1],
            { currentPassword: PASSWORD, password: `another long password ${round}`, passwordRepeat: `another long password ${round}` },
            client,
          ),
        ),
        answer(adminEndAllSessions(await sa(), user.id, client, 'review 03')),
      ]);
      failures.push(...databaseErrors(answers).map((a_) => `round ${round}: ${a_}`));
    }
    expect(failures).toEqual([]);
  }, 120_000);
});

describe('review 03, cancelled parallel runs (review 01 F-12, closed in 74eb73d)', () => {
  // KNOWN-ISSUE: a parallel run that was ended early and whose approval is then taken back is not marked cancelled: approving again for the same day is refused
  it.fails('a run that was ended before its first day and whose approval was then taken back does not keep its days', async () => {
    const hotel = await createUnit('RFP');
    clearGrantCache();
    const start = day(20);
    const input = { rows: ['max'], effectiveDate: start, parallelRun: { legacySystem: 'Altsystem', plannedEndOn: day(50) } };
    await setModuleRowStage(await sa(), hotel, 'max', { from: 'OFF', to: 'TEST' });
    await approveGoLive(await sa(), hotel, input);
    const run = await system((tx) => tx.moduleParallelRun.findFirstOrThrow({ where: { unitId: hotel } }));
    await endParallelRuns(await sa(), hotel, { runIds: [run.id], endedOn: day(25), reason: 'doch kürzer' });
    await setModuleRowStage(await sa(), hotel, 'max', { from: 'TEST', to: 'PILOT' });
    expect(await answer(approveGoLive(await sa(), hotel, input))).toBe('ok');
  });
});
