// Review 07 fixes (docs/plans/review-07-fixes.md): the points the review only reported (R), each shown by a
// test before its fix, as the plan asks. A point that does not reproduce is written down in the plan's status
// block and not changed. The probes of the review itself are in review-07-a.test.ts and review-07-b.test.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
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
import { withScope, systemScope } from '../src/db/scope';
import { SYSTEM_ACTOR } from '../src/platform/actor';
import { stopSenderBoss } from '../src/platform/jobs';
import { authTx, startSession } from '../src/modules/auth/session.service';
import { planDeliveries } from '../src/platform/notifications/delivery.service';
import { eventType } from '../src/platform/notifications/events';
import { notificationHref } from '../src/platform/notifications/infoboard.service';
import { ownerPool, ownerQuery } from '../src/testing';
import { HR_SETTINGS } from '../src/platform/settings/catalogue';
import { getSetting, setSetting } from '../src/platform/settings/settings.service';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';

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
const as = (userId: string) => buildAuthContext(userId);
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
  await savePushSubscription(await as(userId), session.sessionId, newId(), {
    endpoint: `https://fcm.googleapis.com/fcm/send/${newId()}`,
    p256dh: 'BPublicKeyOfTheDevice',
    auth: 'authSecret',
  });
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
