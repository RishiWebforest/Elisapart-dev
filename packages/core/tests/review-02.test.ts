// Review 02 (20 Nov 2026), fixes of docs/plans/review-02-fixes.md. One block per finding; every test
// here was written first and seen to fail on the code review 02 looked at.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  activateDueGoLives,
  AppError,
  approveGoLive,
  assignRole as grantRole,
  authenticateSession,
  berlinDate,
  buildAuthContext,
  changeHotelDirector,
  changePassword,
  changeProfile,
  clearGrantCache,
  createHotel,
  createRole,
  deactivateAccount,
  deactivateRole,
  disconnectDb,
  endRoleAssignment,
  grantSupportAccess,
  newId,
  reauthenticateWithPassword,
  setModuleRowStage,
  signInWithPassword,
  updateAccount,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool } from '../src/testing';
import { AUTH_SETTINGS } from '../src/platform/settings/catalogue';
import { getSetting } from '../src/platform/settings/settings.service';
import { assignRole, createUnit, createUser, createUserWithPassword, system } from './helpers';

const PASSWORD = 'correct horse battery';
const NEW = 'a different long password';
const client = { ip: '203.0.113.77', userAgent: 'Mozilla/5.0 (Macintosh) Chrome/140.0' };
const HOUR = 3_600_000;
const fresh = () => ({ stepUpAt: new Date() });
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 80)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const count = (answers: string[], wanted: string) => answers.filter((a) => a === wanted).length;

let unitA: string;
let superAdmin: string;
const roleIds = new Map<string, string>();
const role = (key: string) => roleIds.get(key) as string;

beforeAll(async () => {
  unitA = await createUnit('ZRA');
  for (const r of await system((tx) => tx.role.findMany({ select: { id: true, key: true } }))) roleIds.set(r.key, r.id);
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  // A second lasting Super Admin, so the last-Super-Admin rule never decides a test here.
  await assignRole(await createUser(), 'SA');
});

beforeEach(() => clearGrantCache());

const owner = ownerPool();
const DAY = 86_400_000;
const day = (offset: number, from = new Date()) => berlinDate(new Date(from.getTime() + offset * DAY));
const stale = { stepUpAt: null };
const sa = () => buildAuthContext(superAdmin);

afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

async function signedIn() {
  const user = await createUserWithPassword(PASSWORD);
  await assignRole(user.id, 'EMP', unitA);
  const { sessionToken } = await signInWithPassword({ email: user.email, password: PASSWORD, client });
  return { ...user, sessionToken, state: await authenticateSession(sessionToken) };
}

// ── F-01 ─────────────────────────────────────────────────────────────────────

describe('F-01: only what a support access gave is tied to that access', () => {
  const assignmentFrom = async (source: 'SETUP_ASSISTANT' | 'ONBOARDING' | 'IMPORT', roleKey: string, scope: 'GROUP_WIDE' | 'UNIT') => {
    const userId = await createUser();
    const id = newId();
    await system((tx) =>
      tx.roleAssignment.create({
        data: {
          id,
          userId,
          roleId: role(roleKey),
          scopeType: scope,
          scopeUnitId: scope === 'UNIT' ? unitA : null,
          reason: scope === 'UNIT' ? null : 'review 02',
          assignedById: superAdmin,
          source,
        },
      }),
    );
    return { userId, id };
  };

  it("the first Super Admin's role (made by the first-admin command) can be ended while others remain", async () => {
    const first = await assignmentFrom('SETUP_ASSISTANT', 'SA', 'GROUP_WIDE');
    clearGrantCache();
    const ended = await endRoleAssignment(await buildAuthContext(superAdmin), first.userId, first.id, { reason: 'Left' });
    expect(ended.endedAt).not.toBeNull();
  });

  it('a role from onboarding or an import can be ended, and its profile changed', async () => {
    const onboarded = await assignmentFrom('ONBOARDING', 'EMP', 'UNIT');
    expect(await answer(endRoleAssignment(await buildAuthContext(superAdmin), onboarded.userId, onboarded.id))).toBe('ok');
    const imported = await assignmentFrom('IMPORT', 'EMP', 'UNIT');
    const changed = await changeProfile(await buildAuthContext(superAdmin), fresh(), imported.userId, {
      fromAssignmentId: imported.id,
      roleId: role('AST'),
    });
    expect(changed.started.roleId).toBe(role('AST'));
  });

  it("a support access's own role still cannot be ended or changed on its own", async () => {
    const support = await createUser({ kind: 'SUPPORT' });
    await grantSupportAccess(await buildAuthContext(superAdmin), fresh(), newId(), {
      supportUserId: support,
      unitId: unitA,
      areas: ['roster-time'],
      endsAt: new Date(Date.now() + 2 * HOUR),
      reason: 'Check',
    });
    const tied = await system((tx) => tx.roleAssignment.findFirstOrThrow({ where: { userId: support, source: 'SUPPORT_GRANT' } }));
    const sa = await buildAuthContext(superAdmin);
    expect(await answer(endRoleAssignment(sa, support, tied.id))).toBe('INVALID_STATE');
    expect(await answer(changeProfile(sa, fresh(), support, { fromAssignmentId: tied.id, roleId: role('AST') }))).not.toBe('ok');
  });
});

// ── F-02 ─────────────────────────────────────────────────────────────────────

describe('F-02: password guesses sent at the same moment inside a session', () => {
  const BURST = 24;
  const ROUNDS = 5;

  it('change password: never more than the limit are tested, and after the end every guess gets the same answer', async () => {
    const allowed = await system((tx) => getSetting(tx, AUTH_SETTINGS.unlockMaxFailedAttempts));
    for (let round = 0; round < ROUNDS; round += 1) {
      const user = await signedIn();
      const answers = await Promise.all(
        Array.from({ length: BURST }, (_, i) =>
          answer(changePassword(user.state, { currentPassword: `guess ${round} ${i}`, password: NEW, passwordRepeat: NEW }, client)),
        ),
      );
      expect(count(answers, 'CURRENT_PASSWORD_WRONG'), `round ${round}: ${answers.join()}`).toBe(allowed);
      expect(count(answers, 'UNAUTHENTICATED')).toBe(BURST - allowed);
      // The session is over, and the right password now gets the same answer as a wrong one.
      await expect(authenticateSession(user.sessionToken)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
      expect(await answer(changePassword(user.state, { currentPassword: PASSWORD, password: NEW, passwordRepeat: NEW }, client))).toBe(
        'UNAUTHENTICATED',
      );
      expect(await answer(changePassword(user.state, { currentPassword: 'wrong again', password: NEW, passwordRepeat: NEW }, client))).toBe(
        'UNAUTHENTICATED',
      );
      // The password is still the old one.
      expect(await answer(signInWithPassword({ email: user.email, password: PASSWORD, client }))).toBe('ok');
    }
  }, 120_000);

  it('lock screen and identity check: never more than the limit are tested, and the right password does not help after the end', async () => {
    const allowed = await system((tx) => getSetting(tx, AUTH_SETTINGS.unlockMaxFailedAttempts));
    for (let round = 0; round < ROUNDS; round += 1) {
      const user = await signedIn();
      const answers = await Promise.all(
        Array.from({ length: BURST }, (_, i) => answer(reauthenticateWithPassword(user.state, `guess ${round} ${i}`, client))),
      );
      const tested = count(answers, 'INVALID_CREDENTIALS') + count(answers, 'UNLOCK_ATTEMPTS_EXHAUSTED');
      expect(tested, `round ${round}: ${answers.join()}`).toBe(allowed);
      expect(count(answers, 'UNAUTHENTICATED')).toBe(BURST - allowed);
      expect(await answer(reauthenticateWithPassword(user.state, PASSWORD, client))).toBe('UNAUTHENTICATED');
    }
  }, 120_000);

  it('the right password among wrong ones sent at once is never confirmed on a session that the same burst ended', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const user = await signedIn();
      const guesses = [...Array.from({ length: BURST }, (_, i) => `guess ${round} ${i}`), PASSWORD];
      const answers = await Promise.all(guesses.map((guess) => answer(reauthenticateWithPassword(user.state, guess, client))));
      const confirmed = answers.at(-1) === 'ok';
      const open = await answer(authenticateSession(user.sessionToken));
      // Either it came in time (the session is still open), or it was not confirmed.
      expect(confirmed && open !== 'ok', `round ${round}: ${answers.join()}`).toBe(false);
    }
  }, 120_000);
});

// ── F-04 ─────────────────────────────────────────────────────────────────────

describe('F-04: a custom role is in use only by holders with no end at all', () => {
  const roleWithHolder = async () => {
    const id = newId();
    await createRole(await sa(), id, {
      name: `R02 Rolle ${id.slice(-8)}`,
      basedOnRoleId: role('AST'),
      permissionKeys: ['technology.ticket_view'],
    });
    const person = await createUser();
    await assignRole(person, 'EMP', unitA);
    const assignment = await grantRole(await sa(), stale, person, newId(), { roleId: id, scopeType: 'UNIT', scopeUnitId: unitA });
    return { id, person, assignmentId: assignment.id };
  };

  it('a holder whose role was ended "on" a later day does not block deactivation; a holder without an end does', async () => {
    const { id, person, assignmentId } = await roleWithHolder();
    expect(await answer(deactivateRole(await sa(), id))).toBe('ROLE_IN_USE');
    await endRoleAssignment(await sa(), person, assignmentId, { endOn: day(10) });
    expect((await deactivateRole(await sa(), id)).active).toBe(false);
  });
});

// ── F-05, F-06 ───────────────────────────────────────────────────────────────

describe('F-05, F-06: the same-moment cases review 02 found', () => {
  const ROUNDS = 6;

  it('F-05: two profile changes for the same role at once leave one new profile, and one caller is told', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const person = await createUser();
      const first = await grantRole(await sa(), stale, person, newId(), { roleId: role('EMP'), scopeType: 'UNIT', scopeUnitId: unitA });
      const [one, two] = [await sa(), await sa()];
      const answers = await Promise.all([
        answer(changeProfile(one, fresh(), person, { fromAssignmentId: first.id, roleId: role('DH') })),
        answer(changeProfile(two, fresh(), person, { fromAssignmentId: first.id, roleId: role('LA') })),
      ]);
      const open = await system((tx) => tx.roleAssignment.count({ where: { userId: person, endedAt: null, validTo: null } }));
      expect({ ok: count(answers, 'ok'), open }, `round ${round}: ${answers.join()}`).toEqual({ ok: 1, open: 1 });
      expect(answers.every((a) => !a.startsWith('non-app-error'))).toBe(true);
    }
  });

  it('F-06: two accounts corrected to the same address at once: one is told the address is taken', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const [a, b] = [await createUser(), await createUser()];
      const versions = await system((tx) => tx.user.findMany({ where: { id: { in: [a, b] } }, select: { id: true, version: true } }));
      const versionOf = (id: string) => versions.find((v) => v.id === id)?.version ?? 1;
      const email = `same-${newId()}@example.test`;
      const [one, two] = [await sa(), await sa()];
      const answers = await Promise.all([
        answer(updateAccount(one, a, { version: versionOf(a), email })),
        answer(updateAccount(two, b, { version: versionOf(b), email })),
      ]);
      expect(answers.sort(), `round ${round}`).toEqual(['EMAIL_TAKEN', 'ok']);
    }
  });

  it("F-06: ending a Super Admin's role while the same account is deactivated never ends in a database error", async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const person = await createUser();
      await assignRole(person, 'SA');
      const assignment = await system((tx) => tx.roleAssignment.findFirstOrThrow({ where: { userId: person } }));
      clearGrantCache();
      const [one, two] = [await sa(), await sa()];
      const answers = await Promise.all([
        answer(endRoleAssignment(one, person, assignment.id, { reason: 'review 02' })),
        answer(deactivateAccount(two, person, { reason: 'review 02' })),
      ]);
      expect(
        answers.filter((a) => a.startsWith('non-app-error')),
        `round ${round}: ${answers.join()}`,
      ).toEqual([]);
    }
  });

  it("F-06: ending a Super Admin's role while its profile is changed never ends in a database error", async () => {
    for (let round = 0; round < 2 * ROUNDS; round += 1) {
      const person = await createUser();
      await assignRole(person, 'SA');
      const assignment = await system((tx) => tx.roleAssignment.findFirstOrThrow({ where: { userId: person } }));
      clearGrantCache();
      const [one, two] = [await sa(), await sa()];
      const answers = await Promise.all([
        answer(endRoleAssignment(one, person, assignment.id, { reason: 'review 02' })),
        answer(changeProfile(two, fresh(), person, { fromAssignmentId: assignment.id, roleId: role('GROUP_MANAGER') })),
      ]);
      expect(
        answers.filter((a) => a.startsWith('non-app-error')),
        `round ${round}: ${answers.join()}`,
      ).toEqual([]);
    }
  });

  it('F-06: the same "create role" request twice at once returns the role to both', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const id = newId();
      const input = { name: `R02 Doppelt ${id.slice(-8)}`, basedOnRoleId: role('AST'), permissionKeys: ['technology.ticket_view'] };
      const [one, two] = [await sa(), await sa()];
      const results = await Promise.all([createRole(one, id, input).catch(code), createRole(two, id, input).catch(code)]);
      expect(
        results.map((r) => (typeof r === 'string' ? r : r.id)),
        `round ${round}`,
      ).toEqual([id, id]);
    }
  });

  it('F-09 (reported): two hotel directors named for one hotel at once leave one director', async () => {
    const hotel = await createUnit('ZRD');
    clearGrantCache();
    for (let round = 0; round < ROUNDS; round += 1) {
      const [a, b] = [await createUser(), await createUser()];
      const [one, two] = [await sa(), await sa()];
      await Promise.all([
        answer(changeHotelDirector(one, fresh(), hotel, { userId: a, acting: false })),
        answer(changeHotelDirector(two, fresh(), hotel, { userId: b, acting: false })),
      ]);
      const directors = await system((tx) =>
        tx.roleAssignment.count({ where: { roleId: role('LA'), scopeUnitId: hotel, endedAt: null, validTo: null } }),
      );
      expect(directors, `round ${round}`).toBe(1);
    }
  });
});

// ── F-07 ─────────────────────────────────────────────────────────────────────

describe('F-07: the go-live job and a manual change of the same hotel', () => {
  it('the job waits for the hotel like every manual change does', async () => {
    const hotel = await createUnit('ZRJ');
    clearGrantCache();
    await setModuleRowStage(await sa(), hotel, 'max', { from: 'OFF', to: 'TEST' });
    await approveGoLive(await sa(), hotel, { rows: ['max'], effectiveDate: day(1) });
    // Someone is in the middle of a change to this hotel: the unit's row is locked.
    const holder = await owner.connect();
    let settled = false;
    try {
      await holder.query('BEGIN');
      // Row-level security is forced for the owner too: without a scope the SELECT would lock nothing.
      await holder.query(`SELECT set_config('app.scope', 'system', true)`);
      // The same lock a manual change takes (lockUnit). A stronger one would also stop the job's audit
      // entry and prove nothing about the job's own lock.
      const locked = await holder.query('SELECT 1 FROM units WHERE id = $1 FOR NO KEY UPDATE', [hotel]);
      expect(locked.rowCount).toBe(1);
      const job = activateDueGoLives(new Date(Date.now() + 2 * DAY)).finally(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(settled).toBe(false);
      await holder.query('COMMIT');
      await job;
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
    }
    const state = await system((tx) => tx.unitModule.findFirstOrThrow({ where: { unitId: hotel, module: 'max' } }));
    expect(state.stage).toBe('PRODUCTION');
  });
});

// ── F-08 ─────────────────────────────────────────────────────────────────────

describe('F-08: "back to setup" only where an approval made the hotel active', () => {
  it('a hotel that was active without any approval (the first hotel) stays active when its first approval is taken back', async () => {
    const hotel = await createUnit('ZRF');
    await system((tx) => tx.unit.update({ where: { id: hotel }, data: { status: 'ACTIVE' } }));
    clearGrantCache();
    await setModuleRowStage(await sa(), hotel, 'max', { from: 'OFF', to: 'TEST' });
    await approveGoLive(await sa(), hotel, { rows: ['max'], effectiveDate: day(5) });
    await setModuleRowStage(await sa(), hotel, 'max', { from: 'TEST', to: 'PILOT' });
    expect((await system((tx) => tx.unit.findUniqueOrThrow({ where: { id: hotel } }))).status).toBe('ACTIVE');
  });

  it('an approval that was taken back never counts as "was live", also after its date has passed', async () => {
    const hotel = (await createHotel(await sa(), newId(), { code: 'ZRG', name: 'Test ZRG', shortName: 'ZRG' })).id;
    clearGrantCache();
    await approveGoLive(await sa(), hotel, { rows: ['hr'], effectiveDate: day(1) });
    await setModuleRowStage(await sa(), hotel, 'hr', { from: 'TEST', to: 'PILOT' });
    expect((await system((tx) => tx.unit.findUniqueOrThrow({ where: { id: hotel } }))).status).toBe('SETUP');
    // Three days later, with the first approval's date in the past: approve again, take it back again.
    const later = new Date(Date.now() + 3 * DAY);
    clearGrantCache();
    const then = () => buildAuthContext(superAdmin, { now: later });
    await approveGoLive(await then(), hotel, { rows: ['hr'], effectiveDate: day(2, later) });
    expect((await system((tx) => tx.unit.findUniqueOrThrow({ where: { id: hotel } }))).status).toBe('ACTIVE');
    await setModuleRowStage(await then(), hotel, 'hr', { from: 'PILOT', to: 'TEST' });
    expect((await system((tx) => tx.unit.findUniqueOrThrow({ where: { id: hotel } }))).status).toBe('SETUP');
  });
});

// ── Review 01, F-12, the point left open: a "cancelled" mark for parallel runs ──

describe('a parallel run of an approval that was taken back', () => {
  it('does not keep its first day: approving again for the same day with a parallel run works', async () => {
    const hotel = await createUnit('ZRC');
    clearGrantCache();
    const start = day(20);
    const input = { rows: ['max'], effectiveDate: start, parallelRun: { legacySystem: 'Altsystem', plannedEndOn: day(50) } };
    await setModuleRowStage(await sa(), hotel, 'max', { from: 'OFF', to: 'TEST' });
    await approveGoLive(await sa(), hotel, input);
    await setModuleRowStage(await sa(), hotel, 'max', { from: 'TEST', to: 'PILOT' });
    const again = await approveGoLive(await sa(), hotel, input);
    const row = again.rows.find((r) => r.key === 'max');
    expect(row?.pendingGoLive?.effectiveDate).toBe(start);
    expect(row?.parallelRun).toMatchObject({ startsOn: start, plannedEndOn: day(50) });
    // The run of the first approval is marked cancelled and is not offered for ending.
    const runs = await system((tx) => tx.moduleParallelRun.findMany({ where: { unitId: hotel }, orderBy: { createdAt: 'asc' } }));
    expect(runs.map((r) => r.cancelledAt !== null)).toEqual([true, false]);
  });

  it('a run that really ran still keeps its days', async () => {
    const hotel = await createUnit('ZRK');
    clearGrantCache();
    await setModuleRowStage(await sa(), hotel, 'max', { from: 'OFF', to: 'TEST' });
    const live = await approveGoLive(await sa(), hotel, {
      rows: ['max'],
      effectiveDate: day(0),
      parallelRun: { legacySystem: 'Altsystem', plannedEndOn: day(30) },
    });
    expect(live.rows.find((r) => r.key === 'max')?.stage).toBe('PRODUCTION');
    await setModuleRowStage(await sa(), hotel, 'max', { from: 'PRODUCTION', to: 'PILOT' });
    expect(
      await answer(
        approveGoLive(await sa(), hotel, {
          rows: ['max'],
          effectiveDate: day(10),
          parallelRun: { legacySystem: 'Alt', plannedEndOn: day(40) },
        }),
      ),
    ).toBe('PERIOD_OVERLAP');
  });
});
