// Review 02 (20 Nov 2026), fixes of docs/plans/review-02-fixes.md. One block per finding; every test
// here was written first and seen to fail on the code review 02 looked at.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  authenticateSession,
  buildAuthContext,
  changePassword,
  changeProfile,
  clearGrantCache,
  disconnectDb,
  endRoleAssignment,
  grantSupportAccess,
  newId,
  reauthenticateWithPassword,
  signInWithPassword,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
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

afterAll(async () => {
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
