// Review 07 fixes (docs/plans/review-07-fixes.md): the points the review only reported (R), each shown by a
// test before its fix, as the plan asks. A point that does not reproduce is written down in the plan's status
// block and not changed. The probes of the review itself are in review-07-a.test.ts and review-07-b.test.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  changeBank,
  changeOwnBank,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createTask,
  disconnectDb,
  endDepartmentHead,
  getEmployee,
  grantRight,
  linkAccount,
  newId,
  savePushSubscription,
  sendDuePushes,
  setDepartmentHead,
  setExitDate,
  setUnitDepartment,
  type CreateEmployeeInput,
} from '../src';
import { endRoleAssignment, revokeRight, runSensitiveGrantReminders } from '../src/modules/access/granting.service';
import { deactivateAccount } from '../src/modules/access/accounts.service';
import { changePassword, removePasskey } from '../src/modules/auth/account.service';
import { passkeySignInOptions, signInWithPasskey } from '../src/modules/auth/passkey.service';
import { signInWithPassword } from '../src/modules/auth/password.service';
import { authenticateSession } from '../src/modules/auth/session.service';
import { deactivateNow } from '../src/modules/hr/lifecycle.service';
import { setFixedSubstitute, substituteCandidates, takeOverTask } from '../src/modules/hr/representation.service';
import { locationChoices } from '../src/modules/locations/locations.service';
import { withScope, systemScope } from '../src/db/scope';
import { SYSTEM_ACTOR } from '../src/platform/actor';
import { stopSenderBoss } from '../src/platform/jobs';
import { authTx, startSession } from '../src/modules/auth/session.service';
import { planDeliveries } from '../src/platform/notifications/delivery.service';
import { eventType } from '../src/platform/notifications/events';
import { revokePushSubscription } from '../src/platform/notifications/preferences.service';
import { sentPushes } from '../src/platform/notifications/push-transport';
import { HR_SETTINGS, NOTIFICATION_SETTINGS } from '../src/platform/settings/catalogue';
import { notificationHref } from '../src/platform/notifications/infoboard.service';
import { ownerPool, ownerQuery } from '../src/testing';
import { getSetting, setSetting } from '../src/platform/settings/settings.service';
import { assignRole, createPasskey, createUnit, createUser, createUserWithPassword, dayFromToday, functionValues, system } from './helpers';

const day = dayFromToday;
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const tag = Date.now().toString(36).slice(-5);
const fresh = { stepUpAt: new Date() };
let unitA: string;
let unitB: string;
let depA: string;
let functionId: string;
let superAdmin: string;
let directorA: string;
let counter = 0;
let depCounter = 0;
const pool = ownerPool();
const as = (userId: string, now?: Date) => buildAuthContext(userId, now ? { now } : {});
const sa = () => as(superAdmin);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `R7-${tag}-${(counter += 1)}`,
  firstName: 'Rita',
  lastName: `Sommer ${counter}`,
  email: `rita-${newId()}@example.test`,
  phone: '+49 331 555 7171',
  entryDate: day(-200),
  unitId: unitA,
  unitDepartmentId: depA,
  functionValueId: functionId,
  ...overrides,
});
const versionOf = async (id: string) => (await getEmployee(await sa(), id)).version;

async function withAccount(roles: Array<[string, string]>) {
  const employee = await createEmployee(await sa(), newId(), person());
  const userId = await createUser();
  for (const [role, unit] of roles) await assignRole(userId, role, unit);
  await linkAccount(await sa(), employee.id, { version: employee.version, userId });
  clearGrantCache();
  return { id: employee.id, userId };
}

async function grant(userId: string, key: string, unitId: string) {
  await grantRight(await sa(), fresh, userId, newId(), {
    permissionKey: key,
    effect: 'GRANT',
    scopeType: 'UNIT',
    scopeUnitId: unitId,
    recordScope: 'ALL',
    validTo: day(20),
    reason: 'Review 07 fixes test',
  });
  clearGrantCache();
}

const delay = () => withScope(systemScope('test: deactivation delay'), (tx) => getSetting(tx, HR_SETTINGS.deactivationDelayDays));
const setDelay = (days: number) =>
  withScope(systemScope('test: deactivation delay'), (tx) => setSetting(tx, SYSTEM_ACTOR, HR_SETTINGS.deactivationDelayDays, days));

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('RXA');
  unitB = await createUnit('RXB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  clearGrantCache();
  const department = await createDepartment(await sa(), newId(), { code: `R${tag}`.toUpperCase().slice(0, 10), name: `Sommer ${tag}` });
  depA = (await setUnitDepartment(await sa(), unitA, department.id, true)).inUnit?.unitDepartmentId as string;
  await setUnitDepartment(await sa(), unitB, department.id, true);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('review 07 fixes, part 1: the reported exit points of F-15', () => {
  it('an exit date before the first day of a planned head is refused, as a head after the exit is', async () => {
    const p = await withAccount([['EMP', unitA]]);
    await setDepartmentHead(await sa(), newId(), { unitDepartmentId: depA, employeeId: p.id, effectiveFrom: day(10) });
    expect(await answer(setExitDate(await sa(), p.id, { version: await versionOf(p.id), exitDate: day(5) }))).toBe('INVALID_STATE');
    // Control: the twin, a head planned after the exit, is refused already.
    const q = await withAccount([['EMP', unitA]]);
    await setExitDate(await sa(), q.id, { version: await versionOf(q.id), exitDate: day(5) });
    expect(await answer(setDepartmentHead(await sa(), newId(), { unitDepartmentId: depA, employeeId: q.id, effectiveFrom: day(10) }))).toBe(
      'INVALID_STATE',
    );
  });

  it('nobody sets their own exit date in the past, as nobody deactivates themselves', async () => {
    const self = await withAccount([['LA', unitA]]);
    await grant(self.userId, 'admin.users_manage', unitA);
    expect(
      await answer(setExitDate(await as(self.userId), self.id, { version: await versionOf(self.id), exitDate: day(-3), reason: 'Selbst' })),
    ).toBe('INVALID_STATE');
    // Control: the same person sets a colleague's past exit.
    const other = await withAccount([['EMP', unitA]]);
    expect(
      await answer(
        setExitDate(await as(self.userId), other.id, { version: await versionOf(other.id), exitDate: day(-3), reason: 'Ausgeschieden' }),
      ),
    ).toBe('ok');
  });

  it('with a delay of 0 days, an exit dated today needs the right of "deactivate now"', async () => {
    const before = await delay();
    await setDelay(0);
    try {
      const p = await withAccount([['EMP', unitA]]);
      // The director manages offboarding in A but not accounts (`admin.users_manage` is the Super Admin's).
      expect(await answer(setExitDate(await as(directorA), p.id, { version: await versionOf(p.id), exitDate: day(0) }))).toBe(
        'PERMISSION_DENIED',
      );
      // Control: tomorrow is an ordinary exit date.
      expect(await answer(setExitDate(await as(directorA), p.id, { version: await versionOf(p.id), exitDate: day(1) }))).toBe('ok');
    } finally {
      await setDelay(before);
    }
  });
});

// ── Part 2: department heads ───────────────────────────────────────────────

async function department(unitId: string) {
  depCounter += 1;
  const made = await createDepartment(await sa(), newId(), {
    code: `H${depCounter}${tag}`.toUpperCase().slice(0, 10),
    name: `Abt H${depCounter} ${tag}`,
  });
  return (await setUnitDepartment(await sa(), unitId, made.id, true)).inUnit?.unitDepartmentId as string;
}
const headRow = (unitDepartmentId: string) =>
  system((tx) =>
    tx.departmentHead.findFirstOrThrow({
      where: { unitDepartmentId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, version: true },
    }),
  );
const running = async (userId: string, unitId: string) =>
  (
    await system((tx) =>
      tx.roleAssignment.findMany({
        where: { userId, scopeUnitId: unitId, validFrom: { lte: new Date() }, OR: [{ endedAt: null }, { endedAt: { gt: new Date() } }] },
        select: { role: { select: { key: true } } },
      }),
    )
  )
    .map((row) => row.role.key)
    .sort();
const headJobs = async (headId: string) =>
  (
    await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'event' = 'hr.department.head-profiles' AND data::text LIKE '%' || $1 || '%'`,
      [headId],
    )
  )[0]?.n ?? 0;
const EVENT = 'hr.department.head-profiles';
/** Yesterday 00:30 UTC: in Berlin inside the quiet period, so the push waits (as in review-04-fixes-notifications). */
const inQuietHours = () => new Date(new Date(Date.now() - 86_400_000).setUTCHours(0, 30, 0, 0));
async function deviceWithPush(userId: string) {
  const session = await authTx((tx) =>
    startSession(tx, {
      user: { id: userId, kind: 'INTERNAL' },
      method: 'PASSWORD',
      deviceKey: null,
      previousSessionToken: null,
      client: { ip: '127.0.0.1', userAgent: 'vitest' },
    }),
  );
  const endpoint = `https://fcm.googleapis.com/fcm/send/${newId()}`;
  const subscriptionId = newId();
  await savePushSubscription(await as(userId), session.sessionId, subscriptionId, {
    endpoint,
    p256dh: 'BPublicKeyOfTheDevice',
    auth: 'authSecret',
  });
  return { sessionId: session.sessionId, endpoint, subscriptionId };
}
/** The head's "access still missing" message for `userId`, held for the quiet period, as the fan-out writes it. */
async function heldHeadMessage(userId: string, account: string, headId: string) {
  const base = eventType(EVENT);
  if (!base) throw new Error('no event');
  const id = newId();
  await ownerQuery(
    pool,
    `INSERT INTO notifications (id, recipient_user_id, event_type_key, entity_type, entity_id, params, mandatory, emergency, dedupe_key, created_at)
     VALUES ($1, $2, $3, 'User', $4, $5::jsonb, false, false, $6, now())`,
    [id, userId, EVENT, account, JSON.stringify({ name: 'Rita', href: `/settings/users/${account}/rights`, headId }), `test:${id}`],
  );
  await withScope(systemScope('test'), (tx) => planDeliveries(tx, { notificationId: id, userId, event: base, now: inQuietHours() }));
}

describe('review 07 fixes, part 2: department heads (F-03 and the reported points of F-15)', () => {
  it('F-03: a first head planned for next week does not leave a second head from today without profiles', async () => {
    const p = await withAccount([]);
    const told = async () =>
      (
        await ownerQuery<{ n: number }>(
          pool,
          `SELECT count(DISTINCT data->>'dedupeKey')::int AS n FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'event' = 'account.rights.changed' AND data->>'recordId' = $1`,
          [p.userId],
        )
      )[0]?.n ?? 0;
    const before = await told();
    await setDepartmentHead(await sa(), newId(), { unitDepartmentId: await department(unitA), employeeId: p.id, effectiveFrom: day(7) });
    // F-15: the person is told that their access changes: one message per request (the fan-out keeps one per key).
    expect(await told()).toBe(before + 1);
    expect(await running(p.userId, unitA)).toEqual([]);
    await setDepartmentHead(await sa(), newId(), { unitDepartmentId: await department(unitA), employeeId: p.id, effectiveFrom: day(0) });
    clearGrantCache();
    expect(await running(p.userId, unitA)).toEqual(['DH', 'EMP']);
  });

  it('F-15: the "access still missing" message opens the person\'s rights page', () => {
    const href = notificationHref({
      eventTypeKey: EVENT,
      entityType: 'User',
      entityId: newId(),
      params: { href: '/settings/users/x/rights' },
    });
    expect(href).toBe('/settings/users/x/rights');
  });

  it('F-15: the message is sent, and when it waited it is checked against its own right, not the session right', async () => {
    const p = await withAccount([['EMP', unitA]]);
    const headId = newId();
    const set = await setDepartmentHead(await as(directorA), headId, {
      unitDepartmentId: await department(unitA),
      employeeId: p.id,
      effectiveFrom: day(0),
    });
    expect(set.profilesPending).toBe(true);
    expect(await headJobs(headId)).toBe(1);
    // A holder of the rights right in A only (no session right) is who the message is for.
    const rightsAdmin = await createUser();
    await assignRole(rightsAdmin, 'EMP', unitA);
    await grant(rightsAdmin, 'admin.rights_manage', unitA);
    await deviceWithPush(rightsAdmin);
    await heldHeadMessage(rightsAdmin, p.userId, headId);
    expect(await sendDuePushes({ userId: rightsAdmin })).toMatchObject({ sent: 1 });
  });

  it('F-15: the same request again still says the access waits', async () => {
    const p = await withAccount([['EMP', unitA]]);
    const headId = newId();
    const input = { unitDepartmentId: await department(unitA), employeeId: p.id, effectiveFrom: day(0) };
    expect((await setDepartmentHead(await as(directorA), headId, input)).profilesPending).toBe(true);
    expect((await setDepartmentHead(await as(directorA), headId, input)).profilesPending).toBe(true);
  });

  it('F-15: a waiting message is not sent once its head was withdrawn', async () => {
    const p = await withAccount([['EMP', unitA]]);
    const headId = newId();
    const unitDepartmentId = await department(unitA);
    await setDepartmentHead(await as(directorA), headId, { unitDepartmentId, employeeId: p.id, effectiveFrom: day(0) });
    const admin = await createUser();
    await assignRole(admin, 'SA');
    await deviceWithPush(admin);
    await heldHeadMessage(admin, p.userId, headId);
    await endDepartmentHead(await sa(), headId, { version: (await headRow(unitDepartmentId)).version, effectiveTo: day(0) });
    clearGrantCache();
    expect(await sendDuePushes({ userId: admin })).toMatchObject({ sent: 0 });
  });
});

// ── Part 3: representation, pickers and lock orders ─────────────────────────────

describe('review 07 fixes, part 3: the reported points of F-17', () => {
  it('the substitute and apartments pickers offer a person whose role in the hotel ends on a later day', async () => {
    const p = await withAccount([['EMP', unitA]]);
    const colleague = await createUser();
    await assignRole(colleague, 'EMP', unitA);
    // Review 09, F-13 (part 0): the apartments picker hands out people 30 at a time by name, so the test finds its
    // colleague by a name of its own, not on a first page that other files' accounts can fill.
    const name = `Kollege F17 ${newId().slice(-8)}`;
    await system((tx) => tx.user.update({ where: { id: colleague }, data: { displayName: name } }));
    const role = await system((tx) =>
      tx.roleAssignment.findFirstOrThrow({ where: { userId: colleague, scopeUnitId: unitA }, select: { id: true } }),
    );
    await endRoleAssignment(await sa(), colleague, role.id, { endOn: day(30) });
    clearGrantCache();
    // Review 09, F-06: the substitute picker lists the hotel's own people first, so no search is needed.
    expect((await substituteCandidates(await sa(), p.id, null)).map((row) => row.userId)).toContain(colleague);
    expect((await locationChoices(await sa(), unitA, name)).people.map((row) => row.userId)).toContain(colleague);
  });
});

describe('review 07 fixes, part 3: the grant cache and a representation (F-20)', () => {
  it("a substitute's rights from a representation are not used past its end, even from the cache", async () => {
    const principal = await createUser();
    await assignRole(principal, 'LA', unitA);
    const substitute = await createUser();
    await assignRole(substitute, 'EMP', unitA);
    clearGrantCache();
    const start = new Date();
    const end = new Date(start.getTime() + 20_000);
    await system((tx) =>
      tx.representation.create({
        data: {
          id: newId(),
          unitId: unitA,
          principalUserId: principal,
          substituteUserId: substitute,
          startsAt: new Date(start.getTime() - 60_000),
          endsAt: end,
          status: 'ACTIVE',
          activatedAt: start,
        },
      }),
    );
    const holds = (ctx: Awaited<ReturnType<typeof as>>) => Boolean(ctx.grants.units.get(unitA)?.get('tasks.manage'));
    // Control: while it runs, the substitute holds the person's right to manage tasks.
    expect(holds(await as(substitute, start))).toBe(true);
    // Five seconds after its end, within the cache's minute.
    expect(holds(await as(substitute, new Date(end.getTime() + 5_000)))).toBe(false);
  });
});

// F-16 (R): pairs of changes said to take their locks in opposite orders. Each pair runs at the same moment for
// several rounds; a database deadlock in any round shows the point. The orders: see the plan's part 3 block.
const show = (name: string, outcomes: string[]) => {
  if (process.env.PROBE_LOG)
    process.stderr.write(
      `[F-16] ${name}: ${process.env.PROBE_LOG === 'full' ? JSON.stringify(outcomes) : outcomes.map((o) => o.slice(0, 40)).join(' | ')}\n`,
    );
};
const deadlocked = (outcome: string) => /deadlock|40P01|P2034/i.test(outcome);
const raw = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) =>
      error instanceof AppError
        ? error.code
        : `non-app-error: ${process.env.PROBE_LOG === 'full' ? String(error) : `${String(error).slice(0, 120)} … ${String(error).slice(-240)}`}`,
  );

describe('review 07 fixes, part 3: lock orders that can meet (F-16)', () => {
  it('a password sign-in and a password change of the same person at the same moment', async () => {
    const client = { ip: '127.0.0.1', userAgent: 'vitest' };
    const outcomes: string[] = [];
    for (let round = 0; round < 6; round += 1) {
      const user = await createUserWithPassword('Kennwort-sicher-1');
      const signedIn = await signInWithPassword({ email: user.email, password: 'Kennwort-sicher-1', client });
      const session = await authenticateSession(signedIn.sessionToken);
      const both = await Promise.all([
        raw(signInWithPassword({ email: user.email, password: 'Kennwort-sicher-1', client })),
        raw(
          changePassword(
            session,
            {
              currentPassword: 'Kennwort-sicher-1',
              password: 'Neues-Kennwort-22',
              passwordRepeat: 'Neues-Kennwort-22',
              endOtherSessions: false,
            },
            client,
          ),
        ),
      ]);
      outcomes.push(...both);
    }
    show('password', outcomes);
    expect(outcomes.filter(deadlocked), outcomes.join(' | ')).toEqual([]);
  });

  it('a passkey sign-in and removing that passkey at the same moment', async () => {
    const client = { ip: '127.0.0.1', userAgent: 'vitest' };
    const outcomes: string[] = [];
    for (let round = 0; round < 6; round += 1) {
      const userId = await createUser();
      const other = await createPasskey(userId, 'Laptop');
      const phone = await createPasskey(userId, 'Telefon');
      const passkeyOf = async (name: string) =>
        (await system((tx) => tx.passkeyCredential.findFirstOrThrow({ where: { userId, name }, select: { id: true } }))).id;
      const first = await passkeySignInOptions();
      const signedIn = await signInWithPasskey({ challengeId: first.challengeId, response: other.get(first.options), client });
      const session = await authenticateSession(signedIn.sessionToken);
      const next = await passkeySignInOptions();
      const both = await Promise.all([
        raw(signInWithPasskey({ challengeId: next.challengeId, response: phone.get(next.options), client })),
        raw(removePasskey(session, await passkeyOf('Telefon'), client)),
      ]);
      outcomes.push(...both);
    }
    show('passkey', outcomes);
    expect(outcomes.filter(deadlocked), outcomes.join(' | ')).toEqual([]);
  });

  it('the exit ending a right given by hand and revoking that right at the same moment', async () => {
    const outcomes: string[] = [];
    for (let round = 0; round < 8; round += 1) {
      const p = await withAccount([['EMP', unitA]]);
      await grant(p.userId, 'tasks.manage', unitA);
      const override = await system((tx) => tx.permissionOverride.findFirstOrThrow({ where: { userId: p.userId }, select: { id: true } }));
      const version = await versionOf(p.id);
      const ctx = await sa();
      const both = await Promise.all([
        raw(deactivateNow(ctx, p.id, { version, reason: 'Ausgeschieden' })),
        raw(revokeRight(ctx, p.userId, override.id, { reason: 'Nicht mehr nötig' })),
      ]);
      outcomes.push(...both);
    }
    show('exit-revoke', outcomes);
    expect(outcomes.filter(deadlocked), outcomes.join(' | ')).toEqual([]);
  });

  it('switching a department off and deactivating its head (from today) at the same moment', async () => {
    const outcomes: string[] = [];
    for (let round = 0; round < 8; round += 1) {
      const p = await withAccount([['EMP', unitA]]);
      const made = await createDepartment(await sa(), newId(), {
        code: `L${round}${tag}${counter}`.toUpperCase().slice(0, 10),
        name: `Lock ${round} ${tag}`,
      });
      const unitDepartmentId = (await setUnitDepartment(await sa(), unitA, made.id, true)).inUnit?.unitDepartmentId as string;
      await setDepartmentHead(await sa(), newId(), { unitDepartmentId, employeeId: p.id, effectiveFrom: day(0) });
      const version = await versionOf(p.id);
      const ctx = await sa();
      const both = await Promise.all([
        raw(setUnitDepartment(ctx, unitA, made.id, false)),
        raw(deactivateNow(ctx, p.id, { version, reason: 'Ausgeschieden' })),
      ]);
      outcomes.push(...both);
    }
    show('department-off', outcomes);
    expect(outcomes.filter(deadlocked), outcomes.join(' | ')).toEqual([]);
  });

  it("a repeated take-over and ending the substitute's role (which hands the tasks back) at the same moment", async () => {
    const outcomes: string[] = [];
    for (let round = 0; round < 8; round += 1) {
      const [principal, substitute] = [await createUser(), await createUser()];
      await assignRole(principal, 'EMP', unitA);
      await assignRole(substitute, 'EMP', unitA);
      clearGrantCache();
      const now = new Date();
      const representationId = newId();
      await system((tx) =>
        tx.representation.create({
          data: {
            id: representationId,
            unitId: unitA,
            principalUserId: principal,
            substituteUserId: substitute,
            startsAt: new Date(now.getTime() - 60_000),
            endsAt: new Date(now.getTime() + 86_400_000),
            status: 'ACTIVE',
            activatedAt: now,
          },
        }),
      );
      const task = await createTask(await sa(), newId(), {
        unitId: unitA,
        title: `Sperre ${tag} ${round}`,
        assigneeUserId: principal,
        dueOn: day(3),
      });
      await takeOverTask(await as(substitute), representationId, task.id);
      const role = await system((tx) =>
        tx.roleAssignment.findFirstOrThrow({ where: { userId: substitute, scopeUnitId: unitA }, select: { id: true } }),
      );
      const [admin, again] = [await sa(), await as(substitute)];
      const both = await Promise.all([
        raw(endRoleAssignment(admin, substitute, role.id)),
        raw(takeOverTask(again, representationId, task.id)),
      ]);
      outcomes.push(...both);
    }
    show('take-over', outcomes);
    expect(outcomes.filter(deadlocked), outcomes.join(' | ')).toEqual([]);
  });

  it('two people deactivated at the same moment who have the same substitutes, in opposite order', async () => {
    const outcomes: string[] = [];
    for (let round = 0; round < 8; round += 1) {
      const [p1, p2, s1, s2] = [await createUser(), await createUser(), await createUser(), await createUser()];
      for (const user of [p1, p2, s1, s2]) {
        await assignRole(user, 'EMP', unitA);
        await assignRole(user, 'EMP', unitB);
      }
      clearGrantCache();
      const now = new Date();
      // Ids follow the order of creation: p1 closes s1 then s2, p2 closes s2 then s1.
      for (const [principal, substitute, unitId] of [
        [p1, s1, unitA],
        [p1, s2, unitB],
        [p2, s2, unitA],
        [p2, s1, unitB],
      ] as const) {
        await system((tx) =>
          tx.representation.create({
            data: {
              id: newId(),
              unitId,
              principalUserId: principal,
              substituteUserId: substitute,
              startsAt: new Date(now.getTime() - 60_000),
              endsAt: new Date(now.getTime() + 86_400_000),
              status: 'ACTIVE',
              activatedAt: now,
            },
          }),
        );
      }
      const ctx = await sa();
      const both = await Promise.all([
        raw(deactivateAccount(ctx, p1, { reason: 'Ausgeschieden' })),
        raw(deactivateAccount(ctx, p2, { reason: 'Ausgeschieden' })),
      ]);
      outcomes.push(...both);
    }
    show('substitutes', outcomes);
    expect(outcomes.filter(deadlocked), outcomes.join(' | ')).toEqual([]);
  });
});

// ── Part 4: screens and smaller points ───────────────────────────────────────

describe('review 07 fixes, part 4: a sensitive role for a time is reminded before it ends (F-11, decision 8)', () => {
  it('once, to the holder and who gave it', async () => {
    // The payroll office's profile holds sensitive rights (the payroll export, its documents); it is for
    // outside accounts.
    const holder = await createUser({ kind: 'PAYROLL_OFFICE' });
    await assignRole(holder, 'PO', unitA);
    const role = await system((tx) =>
      tx.roleAssignment.findFirstOrThrow({ where: { userId: holder, scopeUnitId: unitA, role: { profile: 'PO' } }, select: { id: true } }),
    );
    const now = new Date();
    await system((tx) => tx.roleAssignment.update({ where: { id: role.id }, data: { validTo: new Date(now.getTime() + 3_600_000) } }));
    const sent = () =>
      system((tx) => tx.roleAssignment.findUniqueOrThrow({ where: { id: role.id }, select: { expiryReminderSentAt: true } }));
    expect((await sent()).expiryReminderSentAt).toBeNull();
    await runSensitiveGrantReminders(now);
    expect((await sent()).expiryReminderSentAt).not.toBeNull();
    const jobs = async () =>
      (
        await ownerQuery<{ n: number }>(
          pool,
          `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'dedupeKey' = $1`,
          [`account.rights.sensitive-ending:role:${role.id}`],
        )
      )[0]?.n ?? 0;
    expect(await jobs()).toBe(1);
    await runSensitiveGrantReminders(now);
    expect(await jobs()).toBe(1);
  });
});

/** An IBAN with correct check digits (ISO 13616). */
function iban(n: number): string {
  const bban = `37040044${String(n).padStart(10, '0')}`;
  const digits = `${bban}DE00`.replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
  let rest = 0;
  for (const digit of digits) rest = (rest * 10 + Number(digit)) % 97;
  return `DE${String(98 - rest).padStart(2, '0')}${bban}`;
}
const ownChangeBankValues = async (employeeId: string) =>
  (
    await ownerQuery<{ bank: string }>(
      pool,
      `SELECT data->'params'->>'bank' AS bank FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'event' = 'hr.employee.own-change' AND data->>'recordId' = $1 AND data->>'dedupeKey' LIKE '%:bank' ORDER BY created_on`,
      [employeeId],
    )
  ).map((row) => row.bank);

describe('review 07 fixes, part 4: bank details (F-20, the reported points)', () => {
  it("the person's second own change does not say again that an office entry was replaced", async () => {
    const p = await withAccount([['EMP', unitA]]);
    await changeBank(await sa(), p.id, newId(), { effectiveFrom: day(10), accountHolder: 'Rita Sommer', iban: iban(701) });
    await changeOwnBank(await as(p.userId), newId(), { accountHolder: 'Rita Sommer', iban: iban(702) });
    await changeOwnBank(await as(p.userId), newId(), { accountHolder: 'Rita Sommer', iban: iban(703) });
    expect(await ownChangeBankValues(p.id)).toEqual(['replaced', 'yes']);
  });

  it('whoever entered an office entry that another office entry replaced is told', async () => {
    const p = await withAccount([['EMP', unitA]]);
    const first = await createUser();
    await assignRole(first, 'SA');
    clearGrantCache();
    await changeBank(await as(first), p.id, newId(), { effectiveFrom: day(10), accountHolder: 'Rita Sommer', iban: iban(711) });
    await changeBank(await sa(), p.id, newId(), { effectiveFrom: day(10), accountHolder: 'Rita Sommer', iban: iban(712) });
    const told = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'recordId' = $1 AND data->'recipients'->'users' ? $2`,
      [p.id, first],
    );
    expect(told[0]?.n).toBe(1);
  });
});

describe('review 07 fixes, part 4: push (F-19, the reported points)', () => {
  const keys = { p256dh: 'BPublicKeyOfTheDevice', auth: 'authSecret' };
  it('a waiting push whose access check keeps failing ends after the usual tries, not never', async () => {
    const user = await createUser();
    await assignRole(user, 'EMP', unitA);
    await deviceWithPush(user);
    const task = await createTask(await sa(), newId(), { unitId: unitA, title: `Prüfung ${tag}`, assigneeUserId: user, dueOn: day(3) });
    const base = eventType('tasks.task.assigned');
    if (!base) throw new Error('no event');
    const notificationId = newId();
    await ownerQuery(
      pool,
      `INSERT INTO notifications (id, recipient_user_id, event_type_key, entity_type, entity_id, params, mandatory, emergency, dedupe_key, created_at)
       VALUES ($1, $2, 'tasks.task.assigned', 'Task', $3, $4::jsonb, false, false, $5, now())`,
      [notificationId, user, task.id, JSON.stringify({ title: task.title, actor: 'Marlene' }), `test:${notificationId}`],
    );
    await withScope(systemScope('test'), (tx) => planDeliveries(tx, { notificationId, userId: user, event: base, now: inQuietHours() }));
    // Reading this one task raises a plain database error (a restrictive rule, removed below), as review 06's M4.
    const fn = `r7_check_${tag}`;
    await pool.query(`
      CREATE FUNCTION ${fn}(t uuid) RETURNS boolean LANGUAGE plpgsql AS $$
      BEGIN
        IF t = '${task.id}'::uuid THEN RAISE EXCEPTION 'review 07 test: the read of this task fails'; END IF;
        RETURN true;
      END $$;
      GRANT EXECUTE ON FUNCTION ${fn}(uuid) TO PUBLIC;
      CREATE POLICY ${fn} ON tasks AS RESTRICTIVE FOR SELECT USING (${fn}(id));`);
    try {
      for (let run = 0; run < 5; run += 1) await sendDuePushes({ userId: user, now: new Date(Date.now() + run * 600_000) });
    } finally {
      await pool.query(`DROP POLICY ${fn} ON tasks; DROP FUNCTION ${fn}(uuid);`);
    }
    const [row] = await ownerQuery<{ state: string }>(
      pool,
      `SELECT state::text AS state FROM notification_deliveries WHERE notification_id = $1 AND channel = 'PUSH'`,
      [notificationId],
    );
    expect(row?.state).toBe('FAILED');
  });

  it('an address taken out and registered again starts without its old first failure', async () => {
    const user = await createUser();
    await assignRole(user, 'EMP', unitA);
    const device = await deviceWithPush(user);
    await system((tx) =>
      tx.pushSubscription.update({
        where: { id: device.subscriptionId },
        data: { firstFailureAt: new Date(Date.now() - 2 * 86_400_000), failureCount: 5, revokedAt: new Date(), revokeReason: 'failed' },
      }),
    );
    await savePushSubscription(await as(user), device.sessionId, newId(), { endpoint: device.endpoint, ...keys });
    const row = await system((tx) =>
      tx.pushSubscription.findUniqueOrThrow({ where: { id: device.subscriptionId }, select: { firstFailureAt: true, revokedAt: true } }),
    );
    expect(row).toEqual({ firstFailureAt: null, revokedAt: null });
  });

  it('a device that switched push on again counts as the newest when the limit is lowered', async () => {
    const limit = () => withScope(systemScope('test'), (tx) => getSetting(tx, NOTIFICATION_SETTINGS.pushMaxDevicesPerAccount));
    const setLimit = (n: number) =>
      withScope(systemScope('test'), (tx) => setSetting(tx, SYSTEM_ACTOR, NOTIFICATION_SETTINGS.pushMaxDevicesPerAccount, n));
    const before = await limit();
    await setLimit(3);
    try {
      const user = await createUser();
      await assignRole(user, 'EMP', unitA);
      const first = await deviceWithPush(user);
      await deviceWithPush(user);
      await deviceWithPush(user);
      await revokePushSubscription(await as(user), first.subscriptionId);
      await savePushSubscription(await as(user), first.sessionId, newId(), { endpoint: first.endpoint, ...keys });
      await setLimit(2);
      sentPushes.length = 0;
      await withScope(systemScope('test'), async (tx) => {
        const base = eventType('account.rights.changed');
        if (!base) throw new Error('no event');
        const id = newId();
        await tx.$executeRaw`INSERT INTO notifications (id, recipient_user_id, event_type_key, entity_type, entity_id, params, mandatory, emergency, dedupe_key, created_at)
          VALUES (${id}::uuid, ${user}::uuid, 'account.rights.changed', 'User', ${user}::uuid, '{"actor":"Marlene"}'::jsonb, false, false, ${`test:${id}`}, now())`;
        await planDeliveries(tx, {
          notificationId: id,
          userId: user,
          event: base,
          now: new Date(new Date(Date.now() - 86_400_000).setUTCHours(12, 0, 0, 0)),
        });
      });
      await sendDuePushes({ userId: user });
      expect(sentPushes.map((push) => push.target.endpoint)).toContain(first.endpoint);
    } finally {
      await setLimit(before);
    }
  });
});

describe('review 07 fixes, part 5: a fixed substitute set twice at the same moment (F-21)', () => {
  it('answers one "set" and one declared refusal, never a database error', async () => {
    const outcomes: string[] = [];
    for (let round = 0; round < 12; round += 1) {
      const p = await withAccount([['EMP', unitA]]);
      const [first, second] = [await createUser(), await createUser()];
      await assignRole(first, 'EMP', unitA);
      await assignRole(second, 'EMP', unitA);
      clearGrantCache();
      const ctx = await sa();
      const both = await Promise.all(
        [first, second].map((substituteUserId) =>
          raw(setFixedSubstitute(ctx, newId(), { employeeId: p.id, substituteUserId, validFrom: day(1), coversTasksAndApprovals: true })),
        ),
      );
      outcomes.push(both.sort().join('+'));
    }
    show('fixed substitute', outcomes);
    // A second entry from the same day either replaces the first (RE-1: a new one ends the running one where it
    // starts) or meets it at once; what never comes back is a database error. One round of the first run (2 Dec
    // 2026) gave one, not seen again in 84 rounds; a failure here names the database's code and message.
    for (const outcome of outcomes) expect(outcome, outcomes.join(' | ')).toMatch(/^(ok\+ok|PERIOD_OVERLAP\+ok)$/);
  });
});
