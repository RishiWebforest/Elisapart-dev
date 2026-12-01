// Review 05 fixes, part 5: the rights page (SA-05). A right taken away does not count on the profile's line;
// a department scope names its departments; bank details say "last 4 digits"; the text shown instead of a
// hidden salary is changed for Central and per hotel (PUT /admin/field-rules/:key, foundation plan G-14).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  disconnectDb,
  grantRight,
  linkAccount,
  newId,
  setDepartmentHead,
  setReplacementText,
  setUnitDepartment,
  userRights,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { protectFields } from '../src/platform/rights/engine/fields';
import { withScope } from '../src/db/scope';
import { scopeOf } from '../src/platform/rights/engine/context';
import { assignRole, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';

const stale = { stepUpAt: null };
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const fails = (promise: Promise<unknown>) => promise.then(() => 'ok', code);
const tag = Date.now().toString(36).slice(-5);
let unitA: string;
let unitB: string;
let superAdmin: string;
const as = (userId: string) => buildAuthContext(userId);

beforeAll(async () => {
  unitA = await createUnit('WRA');
  unitB = await createUnit('WRB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('review 05 fixes, part 5: the rights page', () => {
  it('a right taken away does not count on the line of the profile, and the line says which one', async () => {
    const person = await createUser();
    await assignRole(person, 'EMP', unitA);
    await assignRole(person, 'EMP', unitB);
    clearGrantCache();
    const tasksIn = async (unitId: string) =>
      (await userRights(await as(superAdmin), person)).scopes.find((s) => s.unit?.id === unitId)?.rows.find((r) => r.rowKey === 'tasks');
    const before = await tasksIn(unitA);
    expect(before?.rights.find((r) => r.key === 'tasks.view')).toMatchObject({ takenAway: false });

    await grantRight(await as(superAdmin), stale, person, newId(), {
      permissionKey: 'tasks.view',
      effect: 'DENY',
      scopeType: 'UNIT',
      scopeUnitId: unitA,
      reason: 'Tasks only through the hotel director',
    });
    clearGrantCache();
    const after = await tasksIn(unitA);
    expect(after?.rights.find((r) => r.key === 'tasks.view')).toMatchObject({ takenAway: true });
    // What the line says is what the other rights of the profile give, no more.
    const otherRead = after?.rights.filter((r) => r.level === 'READ' && !r.takenAway) ?? [];
    if (otherRead.length === 0) expect(after?.read).toBe('NONE');
    else expect(after?.read).not.toBe('ALL');
    // The other hotel is not reached by the deny.
    expect((await tasksIn(unitB))?.rights.find((r) => r.key === 'tasks.view')).toMatchObject({ takenAway: false });
    expect((await tasksIn(unitB))?.read).toBe(before?.read);
  });

  it('a department scope names the departments the person heads there; bank details show the last 4 digits', async () => {
    const functionId = (await functionValues(['Rezeption'])).Rezeption as string;
    const sa = await as(superAdmin);
    const department = await createDepartment(sa, newId(), { code: `R${tag}`.toUpperCase().slice(0, 10), name: `Etage ${tag}` });
    const unitDepartmentId = (await setUnitDepartment(sa, unitA, department.id, true)).inUnit?.unitDepartmentId as string;
    const employee = await createEmployee(sa, newId(), {
      employeeNumber: `RP-${tag}`,
      firstName: 'Rita',
      lastName: `Page ${tag}`,
      email: `rita-${newId()}@example.test`,
      phone: '+49 331 555 5001',
      entryDate: dayFromToday(-30),
      unitId: unitA,
      unitDepartmentId,
      functionValueId: functionId,
    });
    const person = await createUser();
    await assignRole(person, 'DH', unitA);
    await linkAccount(sa, employee.id, { version: employee.version, userId: person });
    clearGrantCache();
    await setDepartmentHead(await as(superAdmin), newId(), { unitDepartmentId, employeeId: employee.id, effectiveFrom: dayFromToday(0) });
    clearGrantCache();

    const view = await userRights(await as(superAdmin), person);
    expect(view.headedDepartments).toEqual([{ unitId: unitA, names: [`Etage ${tag}`] }]);
    expect(view.fields.find((f) => f.key === 'hr.employee.bank')?.lastFourShown).toBe(true);
    expect(view.fields.find((f) => f.key === 'hr.employee.salary')?.lastFourShown).toBe(false);
  });

  it('the text instead of a hidden salary: Central, a hotel of its own, back to Central; refusals', async () => {
    const sa = await as(superAdmin);
    const director = await createUser();
    await assignRole(director, 'LA', unitA);
    clearGrantCache();
    const shown = async (unitId: string) => {
      const ctx = await as(director);
      return withScope(scopeOf(ctx), async (tx) => {
        const { hiddenFields } = await protectFields(
          tx,
          ctx,
          [{ salary: 100 }],
          [{ fieldKey: 'hr.employee.salary', paths: ['salary'], subject: () => ({ unitId, subjectEmployeeId: newId() }) }],
        );
        return hiddenFields.find((f) => f.field === 'salary')?.text;
      });
    };
    const central = (await userRights(sa, director)).fields
      .find((f) => f.key === 'hr.employee.salary')
      ?.texts.find((t) => t.unitId === null);
    expect(central).toBeDefined();

    // Refusals: a person without the right, no German text for Central, an old version, a field without a text.
    expect(await fails(setReplacementText(await as(director), 'hr.employee.salary', { unitId: null, de: 'Nein' }))).toBe(
      'PERMISSION_DENIED',
    );
    expect(await fails(setReplacementText(sa, 'hr.employee.salary', { unitId: null, de: '  ' }))).toBe('VALIDATION_ERROR');
    expect(
      await fails(setReplacementText(sa, 'hr.employee.salary', { unitId: null, de: 'Alt', version: (central?.version ?? 1) + 5 })),
    ).toBe('VERSION_CONFLICT');
    expect(await fails(setReplacementText(sa, 'hr.employee.salaryDerived', { unitId: null, de: 'x' }))).toBe('NOT_FOUND');
    expect(await fails(setReplacementText(sa, 'hr.employee.salary', { unitId: newId(), de: 'x' }))).toBe('NOT_FOUND');

    const centralText = `Vertraulich ${tag}`;
    const changed = await setReplacementText(sa, 'hr.employee.salary', { unitId: null, de: centralText, version: central?.version });
    expect(changed).toMatchObject({ unitId: null, de: centralText, active: true });
    clearGrantCache();
    expect(await shown(unitA)).toBe(centralText);

    const hotel = await setReplacementText(sa, 'hr.employee.salary', { unitId: unitA, de: `Nur im Büro ${tag}`, en: `Office only ${tag}` });
    expect(await shown(unitA)).toBe(`Nur im Büro ${tag}`);
    // Empty: the hotel's own text is taken away, the central one shows again.
    const gone = await setReplacementText(sa, 'hr.employee.salary', { unitId: unitA, de: '', version: hotel.version });
    expect(gone.active).toBe(false);
    expect(await shown(unitA)).toBe(centralText);

    // Each change is in the history, as a change of a setting.
    const history = await system(async (tx) => {
      const rules = await tx.fieldMaskRule.findMany({
        where: { fieldKey: 'hr.employee.salary', unitId: { in: [unitA] } },
        select: { id: true },
      });
      return tx.auditEntry.count({ where: { entityType: 'Setting', action: 'CONFIG_CHANGE', entityId: { in: rules.map((r) => r.id) } } });
    });
    expect(history).toBe(2);
    // Central back as it was, for the other tests.
    await setReplacementText(sa, 'hr.employee.salary', { unitId: null, de: central?.de ?? '', en: central?.en, version: changed.version });
  });
});
