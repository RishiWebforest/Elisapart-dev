// Review 06 fixes, part 2 (docs/plans/review-06-fixes.md): a representation can be extended (F-15, decision 9)
// within `representation.maxDays` from its start, by who may start one in the person's home hotel; the
// person stood in for works in the hotel too (F-17, W4). A reader of two hotels (directs B, works in A) may
// not extend a representation of A (review 05, entry condition 5).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  disconnectDb,
  endRepresentation,
  extendRepresentation,
  linkAccount,
  newId,
  representationOf,
  setUnitDepartment,
  startRepresentation,
  createTask,
  takeOverTask,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { HR_SETTINGS } from '../src/platform/settings/catalogue';
import { getSetting } from '../src/platform/settings/settings.service';
import { assignRole, atTheSameMoment, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';

const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const reason = (error: unknown) =>
  error instanceof AppError && error.code === 'VALIDATION_ERROR' && error.details[0]
    ? `${error.code}:${error.details[0].field}.${error.details[0].code}`
    : code(error);
const answer = (promise: Promise<unknown>) => promise.then(() => 'ok', reason);
const tag = Date.now().toString(36).slice(-5);
const DAY = 86_400_000;
let unitA: string;
let unitB: string;
let superAdmin: string;
let director: string;
let reader: string;
let unitDepartmentId: string;
let functionId: string;
let maxDays: number;
const as = (userId: string) => buildAuthContext(userId);
const director_ = () => director;
let counter = 0;

async function personWithAccount(role: 'EMP' | 'LA' | null = 'EMP') {
  const employee = await createEmployee(await as(superAdmin), newId(), {
    employeeNumber: `V6-${tag}-${(counter += 1)}`,
    firstName: 'Vera',
    lastName: `Länger ${counter}`,
    email: `vera-${newId()}@example.test`,
    phone: '+49 331 555 6060',
    entryDate: dayFromToday(-100),
    unitId: unitA,
    unitDepartmentId,
    functionValueId: functionId,
  });
  const userId = await createUser();
  if (role) await assignRole(userId, role, unitA);
  await linkAccount(await as(superAdmin), employee.id, { version: employee.version, userId });
  clearGrantCache();
  return { employeeId: employee.id, userId };
}

async function running(days = 10) {
  const principal = await personWithAccount();
  const substitute = await createUser();
  await assignRole(substitute, 'EMP', unitA);
  clearGrantCache();
  const id = newId();
  const startsAt = new Date();
  await startRepresentation(await as(director), id, {
    employeeId: principal.employeeId,
    substituteUserId: substitute,
    startsAt: startsAt.toISOString(),
    endsAt: new Date(startsAt.getTime() + days * DAY).toISOString(),
  });
  const row = (await representationOf(await as(director), principal.employeeId)).representations.find((r) => r.id === id);
  if (!row) throw new Error('setup: representation');
  return { id, principal, substitute, startsAt, version: row.version, endsAt: new Date(row.endsAt as string) };
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('XQE');
  unitB = await createUnit('XQF');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitA);
  reader = await createUser();
  await assignRole(reader, 'LA', unitB);
  await assignRole(reader, 'EMP', unitA);
  clearGrantCache();
  const department = await createDepartment(await as(superAdmin), newId(), {
    code: `V${tag}`.toUpperCase().slice(0, 10),
    name: `Länger ${tag}`,
  });
  unitDepartmentId = (await setUnitDepartment(await as(superAdmin), unitA, department.id, true)).inUnit?.unitDepartmentId as string;
  maxDays = await system((tx) => getSetting(tx, HR_SETTINGS.representationMaxDays));
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('review 06 fixes, part 2: extending a representation (F-15, decision 9)', () => {
  it('a later end within the set days from the start; written to the history; refusals', async () => {
    const r = await running(10);
    const later = new Date(r.startsAt.getTime() + 30 * DAY).toISOString();
    // Refusals first: an earlier end, beyond the limit from the start, an old version, someone without the right.
    expect(
      await answer(
        extendRepresentation(await as(director), r.id, { version: r.version, endsAt: new Date(r.endsAt.getTime() - DAY).toISOString() }),
      ),
    ).toBe('VALIDATION_ERROR:endsAt.before_current');
    expect(
      await answer(
        extendRepresentation(await as(director), r.id, {
          version: r.version,
          endsAt: new Date(r.startsAt.getTime() + (maxDays + 1) * DAY).toISOString(),
        }),
      ),
    ).toBe('VALIDATION_ERROR:endsAt.too_long');
    expect(await answer(extendRepresentation(await as(director), r.id, { version: r.version + 1, endsAt: later }))).toBe(
      'VERSION_CONFLICT',
    );
    expect(await answer(extendRepresentation(await as(r.substitute), r.id, { version: r.version, endsAt: later }))).toBe(
      'PERMISSION_DENIED',
    );
    // A reader of two hotels: directs B, works in A. The representation is A's.
    expect(await answer(extendRepresentation(await as(reader), r.id, { version: r.version, endsAt: later }))).toBe('PERMISSION_DENIED');

    await extendRepresentation(await as(director), r.id, { version: r.version, endsAt: later });
    const row = (await representationOf(await as(director), r.principal.employeeId)).representations.find((x) => x.id === r.id);
    expect([row?.status, row?.endsAt]).toEqual(['ACTIVE', later]);
    const history = await system((tx) =>
      tx.auditEntry.count({ where: { entityType: 'Representation', entityId: r.id, action: 'UPDATE' } }),
    );
    expect(history).toBe(1);
    // Over: nothing to extend.
    await endRepresentation(await as(director), r.id, { version: row?.version ?? 0 });
    expect(await answer(extendRepresentation(await as(director), r.id, { version: (row?.version ?? 0) + 1, endsAt: later }))).toBe(
      'INVALID_STATE',
    );
  });

  it('the substitute must still work in the hotel until the new end', async () => {
    const r = await running(10);
    // The substitute's role ends in 20 days: up to then is fine, beyond is not.
    await system((tx) =>
      tx.roleAssignment.updateMany({
        where: { userId: r.substitute, scopeUnitId: unitA },
        data: { validTo: new Date(Date.now() + 20 * DAY) },
      }),
    );
    clearGrantCache();
    const beyond = new Date(r.startsAt.getTime() + 25 * DAY).toISOString();
    expect(await answer(extendRepresentation(await as(director), r.id, { version: r.version, endsAt: beyond }))).toBe(
      'SUBSTITUTE_NOT_IN_HOTEL',
    );
    const within = new Date(r.startsAt.getTime() + 15 * DAY).toISOString();
    expect(await answer(extendRepresentation(await as(director), r.id, { version: r.version, endsAt: within }))).toBe('ok');
  });
});

describe('review 06 fixes, part 2: the person stood in for (F-17, W4)', () => {
  it('works in the hotel for the period: no account role there, or an invited account, is refused', async () => {
    const substitute = await createUser();
    await assignRole(substitute, 'EMP', unitA);
    const roleless = await personWithAccount(null);
    clearGrantCache();
    const startAs = async (employeeId: string) =>
      answer(
        startRepresentation(await as(director), newId(), {
          employeeId,
          substituteUserId: substitute,
          startsAt: new Date().toISOString(),
          endsAt: new Date(Date.now() + 3 * DAY).toISOString(),
        }),
      );
    expect(await startAs(roleless.employeeId)).toBe('VALIDATION_ERROR:principalUserId.not_in_hotel');
    const invited = await personWithAccount();
    await system((tx) => tx.user.update({ where: { id: invited.userId }, data: { status: 'INVITED' } }));
    expect(await startAs(invited.employeeId)).toBe('VALIDATION_ERROR:principalUserId.not_in_hotel');
  });
});

describe('review 06 fixes, part 5: the reported points of F-17', () => {
  it('a task taken over at the moment the representation ends is in the return summary, or not taken over at all', async () => {
    const outcomes: string[] = [];
    for (let round = 0; round < 6; round += 1) {
      const r = await running(10);
      const task = await createTask(await as(superAdmin), newId(), {
        unitId: unitA,
        title: `Moment ${tag} ${round}`,
        assigneeUserId: r.principal.userId,
        dueOn: new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10),
      });
      clearGrantCache();
      const ctx = await as(r.substitute);
      const director = await as(director_());
      const [ended, taken] = await atTheSameMoment(
        (tx) => tx.$queryRaw`SELECT id FROM representations WHERE id = ${r.id}::uuid FOR UPDATE`,
        [() => answer(endRepresentation(director, r.id, { version: r.version })), () => answer(takeOverTask(ctx, r.id, task.id))],
      );
      const summary = await system((tx) =>
        tx.returnSummary.findFirst({ where: { userId: r.principal.userId }, select: { content: true } }),
      );
      const inSummary = JSON.stringify(summary?.content ?? {}).includes(task.id);
      const assignee = (await system((tx) => tx.task.findUniqueOrThrow({ where: { id: task.id }, select: { assigneeUserId: true } })))
        .assigneeUserId;
      outcomes.push(`${ended}/${taken}/${inSummary}/${assignee === r.substitute ? 'S' : 'P'}`);
      // Either it was taken over before the end (with the substitute, and named in the summary), or refused.
      if (taken === 'ok')
        expect({ inSummary, assignee: assignee === r.substitute }, outcomes.join(' ')).toEqual({ inSummary: true, assignee: true });
      else expect(assignee === r.principal.userId, outcomes.join(' ')).toBe(true);
    }
  });
});
