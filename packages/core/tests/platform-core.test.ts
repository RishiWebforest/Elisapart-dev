// Settings, audit and numbering (docs/plans/foundation.md X-1…X-7; area 02).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  allocateProcessNumber,
  AUTH_SETTINGS,
  defineSetting,
  diffChanges,
  disconnectDb,
  ensureAuditPartitions,
  getSetting,
  newId,
  recordSensitiveAccess,
  runWithContext,
  setSetting,
  settingByKey,
  SYSTEM_ACTOR,
  withScope,
  writeAudit,
  type Actor,
} from '../src';
import { ownerPool, ownerQuery } from '../src/testing';
import { createUnit, createUser, system } from './helpers';

const owner = ownerPool();
let unitA: string;
let unitB: string;
let admin: Actor;

beforeAll(async () => {
  unitA = await createUnit('PAA');
  unitB = await createUnit('PBB');
  admin = { type: 'USER', userId: await createUser(), label: 'Marlene Vogt' };
});
afterAll(async () => {
  await owner.end();
  await disconnectDb();
});

const inUnit = <T>(unitId: string, fn: Parameters<typeof withScope<T>>[1], groupLevel = false) =>
  withScope({ kind: 'units', unitIds: [unitId], groupLevel }, fn);

describe('settings', () => {
  const anyValue = defineSetting({
    key: `test.any.${newId()}`,
    schema: z.enum(['SICK', 'ABSENT']),
    default: 'SICK',
    overridePolicy: 'UNIT_ANY',
    source: 'test',
  });
  const stricter = defineSetting({
    key: `test.stricter.${newId()}`,
    schema: z.number().int().min(1),
    default: 15,
    overridePolicy: 'UNIT_STRICTER_ONLY',
    isStricter: (unitValue, centralValue) => unitValue <= centralValue,
    source: 'test',
  });

  it('without a row the default from code applies', async () => {
    expect(await system((tx) => getSetting(tx, AUTH_SETTINGS.sessionLockAfterMinutes))).toBe(15);
  });

  it('a unit value wins over the central value, only for that unit', async () => {
    await system((tx) => setSetting(tx, admin, anyValue, 'ABSENT', { unitId: unitA, reason: 'Works council' }));
    expect(await system((tx) => getSetting(tx, anyValue, { unitId: unitA }))).toBe('ABSENT');
    expect(await system((tx) => getSetting(tx, anyValue, { unitId: unitB }))).toBe('SICK');
  });

  it('a value takes effect on its date and the old one stays in the history', async () => {
    const key = defineSetting({
      key: `test.dated.${newId()}`,
      schema: z.number().int(),
      default: 1,
      overridePolicy: 'UNIT_ANY',
      source: 'test',
    });
    const tomorrow = new Date(Date.now() + 86_400_000);
    await system((tx) => setSetting(tx, admin, key, 2));
    await system((tx) => setSetting(tx, admin, key, 3, { effectiveFrom: tomorrow }));
    expect(await system((tx) => getSetting(tx, key))).toBe(2);
    expect(await system((tx) => getSetting(tx, key, { at: new Date(tomorrow.getTime() + 1000) }))).toBe(3);
    expect(await system((tx) => tx.setting.count({ where: { key: key.key } }))).toBe(2);
  });

  it('"restore default" on a unit goes back to the central value and keeps the earlier row', async () => {
    await system((tx) => setSetting(tx, admin, anyValue, null, { unitId: unitA }));
    expect(await system((tx) => getSetting(tx, anyValue, { unitId: unitA }))).toBe('SICK');
    expect(await system((tx) => tx.setting.count({ where: { key: anyValue.key, unitId: unitA } }))).toBe(2);
  });

  it('refuses a unit value for a central-only setting, and a less strict one (422 SETTING_POLICY_VIOLATION)', async () => {
    await expect(system((tx) => setSetting(tx, admin, AUTH_SETTINGS.sessionLockAfterMinutes, 10, { unitId: unitA }))).rejects.toMatchObject(
      {
        code: 'SETTING_POLICY_VIOLATION',
        status: 422,
      },
    );
    await expect(system((tx) => setSetting(tx, admin, stricter, 30, { unitId: unitA }))).rejects.toMatchObject({
      code: 'SETTING_POLICY_VIOLATION',
    });
    await system((tx) => setSetting(tx, admin, stricter, 10, { unitId: unitA }));
  });

  it('refuses a value of the wrong type (400) and an unknown key (404)', async () => {
    await expect(system((tx) => setSetting(tx, admin, anyValue, 'MAYBE' as never))).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 400,
    });
    expect(() => settingByKey('nope.nothing')).toThrow(expect.objectContaining({ code: 'NOT_FOUND', status: 404 }));
    expect(settingByKey('auth.session.lockAfterMinutes').default).toBe(15);
  });

  it('a hotel cannot change the central value or another hotel’s value; group level can', async () => {
    await expect(inUnit(unitA, (tx) => setSetting(tx, admin, anyValue, 'ABSENT'))).rejects.toThrow(/row-level security/);
    await expect(inUnit(unitA, (tx) => setSetting(tx, admin, anyValue, 'ABSENT', { unitId: unitB }))).rejects.toThrow(/row-level security/);
    await inUnit(unitA, (tx) => setSetting(tx, admin, anyValue, 'ABSENT'), true);
    expect(await inUnit(unitB, (tx) => getSetting(tx, anyValue, { unitId: unitB }))).toBe('ABSENT');
  });

  it('a row in effect cannot be changed or removed; one that has not started can be removed', async () => {
    await expect(system((tx) => tx.setting.updateMany({ where: { key: anyValue.key }, data: { reason: 'x' } }))).rejects.toThrow(
      /permission denied/,
    );
    await expect(system((tx) => tx.setting.deleteMany({ where: { key: anyValue.key } }))).rejects.toThrow(/SETTING_IN_EFFECT/);
    const future = defineSetting({
      key: `test.future.${newId()}`,
      schema: z.number(),
      default: 1,
      overridePolicy: 'UNIT_ANY',
      source: 'test',
    });
    await system((tx) => setSetting(tx, admin, future, 5, { effectiveFrom: new Date(Date.now() + 86_400_000) }));
    expect((await system((tx) => tx.setting.deleteMany({ where: { key: future.key } }))).count).toBe(1);
  });

  it('every change writes an audit entry with the old and the new value', async () => {
    const key = defineSetting({
      key: `test.audited.${newId()}`,
      schema: z.number(),
      default: 1,
      overridePolicy: 'UNIT_ANY',
      source: 'test',
    });
    await system((tx) => setSetting(tx, admin, key, 7, { reason: 'Client request' }));
    const entries = await system((tx) =>
      tx.auditEntry.findMany({ where: { action: 'CONFIG_CHANGE', actorUserId: admin.userId, reason: 'Client request' } }),
    );
    expect(entries.at(-1)?.changes).toEqual([{ field: key.key, old: 1, new: 7 }]);
  });
});

describe('audit', () => {
  const entry = (unitId: string | null) => ({
    unitId,
    module: 'admin',
    entityType: 'Unit' as const,
    entityId: newId(),
    action: 'UPDATE' as const,
    changes: [{ field: 'name', old: 'a', new: 'b' }],
  });

  it('carries the actor, the request id of the context and the changes', async () => {
    const requestId = newId();
    const id = await runWithContext({ requestId }, () => system((tx) => writeAudit(tx, admin, entry(unitA))));
    const row = (await system((tx) => tx.auditEntry.findMany({ where: { id } })))[0];
    expect(row).toMatchObject({ actorType: 'USER', actorLabel: 'Marlene Vogt', requestId, unitId: unitA, rootEntityType: 'Unit' });
  });

  it('automatic actions are labelled System', async () => {
    const id = await system((tx) => writeAudit(tx, SYSTEM_ACTOR, entry(null)));
    const row = (await system((tx) => tx.auditEntry.findMany({ where: { id } })))[0];
    expect(row).toMatchObject({ actorType: 'SYSTEM', actorLabel: 'System' });
  });

  it('a hotel reads its own entries; group-level entries need group level', async () => {
    const [own, other, central] = await system(async (tx) => [
      await writeAudit(tx, admin, entry(unitA)),
      await writeAudit(tx, admin, entry(unitB)),
      await writeAudit(tx, admin, entry(null)),
    ]);
    const visible = async (groupLevel: boolean) =>
      (await inUnit(unitA, (tx) => tx.auditEntry.findMany({ where: { id: { in: [own, other, central] as string[] } } }), groupLevel))
        .map((r) => r.id)
        .sort();
    expect(await visible(false)).toEqual([own]);
    expect(await visible(true)).toEqual([own, central].sort());
  });

  it('anyone may log a group-level action of their own, but not an entry for another hotel', async () => {
    await inUnit(unitA, (tx) => writeAudit(tx, admin, entry(null)));
    await expect(inUnit(unitA, (tx) => writeAudit(tx, admin, entry(unitB)))).rejects.toThrow(/row-level security/);
  });

  it('nobody can change or delete an entry, not even the owner role', async () => {
    await expect(system((tx) => tx.auditEntry.deleteMany({}))).rejects.toThrow(/permission denied/);
    // Two layers. Row-level security is forced and has no update or delete policy, so even the owner
    // matches no row. For a role that bypasses row-level security the trigger refuses.
    const count = () =>
      ownerQuery<{ n: number }>(owner, `SELECT count(*)::int AS n FROM audit.entries WHERE reason IS DISTINCT FROM 'rewritten'`);
    const before = (await count())[0]?.n;
    await ownerQuery(owner, `UPDATE audit.entries SET reason = 'rewritten'`);
    await ownerQuery(owner, `DELETE FROM audit.entries`);
    expect((await count())[0]?.n).toBe(before);
    await system((tx) => tx.securityEvent.create({ data: { id: newId(), type: 'LOGIN_FAILED' } }));
    await expect(ownerQuery(owner, `DELETE FROM audit.security_events`)).rejects.toThrow(/AUDIT_APPEND_ONLY/);
    await expect(ownerQuery(owner, `UPDATE audit.security_events SET suspicious = true`)).rejects.toThrow(/AUDIT_APPEND_ONLY/);
  });

  it('the partition job finds the next months already there and creates none twice', async () => {
    expect(await ensureAuditPartitions()).toEqual({ entries: 0, sensitive_access: 0, security_events: 0 });
  });

  it('diffChanges lists only what changed and marks protected fields', () => {
    expect(
      diffChanges(
        { name: 'a', salary: 100, city: 'Potsdam' },
        { name: 'a', salary: 120, city: 'Werder' },
        { salary: 'hr.employee.salary' },
      ),
    ).toEqual([
      { field: 'salary', old: 100, new: 120, sensitivity: 'hr.employee.salary' },
      { field: 'city', old: 'Potsdam', new: 'Werder' },
    ]);
  });

  it('a read of sensitive data is logged and cannot be removed', async () => {
    await system((tx) =>
      recordSensitiveAccess(tx, {
        unitId: unitA,
        userId: admin.userId as string,
        accessType: 'REVEAL_MASKED',
        fieldKey: 'identity.security.ip',
        entityType: 'User',
        entityId: newId(),
      }),
    );
    const count = () => system((tx) => tx.sensitiveAccess.count({ where: { userId: admin.userId as string } }));
    expect(await count()).toBe(1);
    await expect(system((tx) => tx.sensitiveAccess.deleteMany({}))).rejects.toThrow(/permission denied/);
    await ownerQuery(owner, `DELETE FROM audit.sensitive_access`);
    expect(await count()).toBe(1);
  });
});

describe('process numbers', () => {
  const number = (unitId: string, type: 'REP' | 'VAC', at?: Date) =>
    system((tx) => allocateProcessNumber(tx, { unitId, type, entityType: 'Task', entityId: newId(), at }));

  it('counts per hotel, type and year, in the format <UNIT>-<TYPE>-<YYYY>-<NNNNN>', async () => {
    const at = new Date('2027-03-10T10:00:00Z');
    expect(await number(unitA, 'REP', at)).toBe('PAA-REP-2027-00001');
    expect(await number(unitA, 'REP', at)).toBe('PAA-REP-2027-00002');
    expect(await number(unitA, 'VAC', at)).toBe('PAA-VAC-2027-00001');
    expect(await number(unitB, 'REP', at)).toBe('PBB-REP-2027-00001');
    expect(await number(unitA, 'REP', new Date('2028-01-05T10:00:00Z'))).toBe('PAA-REP-2028-00001');
  });

  it('takes the year in Europe/Berlin: 23:30 UTC on New Year’s Eve is already the new year', async () => {
    expect(await number(unitB, 'VAC', new Date('2029-12-31T23:30:00Z'))).toBe('PBB-VAC-2030-00001');
  });

  it('a rolled-back transaction gives its number back', async () => {
    const at = new Date('2031-06-01T10:00:00Z');
    await expect(
      system(async (tx) => {
        await allocateProcessNumber(tx, { unitId: unitA, type: 'REP', entityType: 'Task', entityId: newId(), at });
        throw new Error('record could not be saved');
      }),
    ).rejects.toThrow('record could not be saved');
    expect(await number(unitA, 'REP', at)).toBe('PAA-REP-2031-00001');
  });

  it('parallel requests never get the same number', async () => {
    const at = new Date('2032-06-01T10:00:00Z');
    const numbers = await Promise.all(Array.from({ length: 12 }, () => number(unitA, 'VAC', at)));
    expect(new Set(numbers).size).toBe(12);
    expect([...numbers].sort().at(-1)).toBe('PAA-VAC-2032-00012');
  });

  it('a record gets one number, and an unregistered type gets none', async () => {
    const entityId = newId();
    const allocate = () => system((tx) => allocateProcessNumber(tx, { unitId: unitA, type: 'REP', entityType: 'Task', entityId }));
    await allocate();
    await expect(allocate()).rejects.toThrow();
    await expect(
      system((tx) => allocateProcessNumber(tx, { unitId: unitA, type: 'XXX' as never, entityType: 'Task', entityId: newId() })),
    ).rejects.toThrow(/not registered/);
  });

  it('the first number fixes the hotel code for ever', async () => {
    const unit = await createUnit('PCC');
    expect((await system((tx) => tx.unit.findUniqueOrThrow({ where: { id: unit } }))).codeFixedAt).toBeNull();
    await number(unit, 'REP');
    expect((await system((tx) => tx.unit.findUniqueOrThrow({ where: { id: unit } }))).codeFixedAt).not.toBeNull();
    await expect(system((tx) => tx.unit.update({ where: { id: unit }, data: { code: 'PCX' } }))).rejects.toThrow(/UNIT_CODE_FIXED/);
  });

  it("another hotel's numbers are invisible and cannot be issued for it", async () => {
    expect(await inUnit(unitB, (tx) => tx.processNumber.count({ where: { unitId: unitA } }))).toBe(0);
    await expect(
      inUnit(unitB, (tx) => allocateProcessNumber(tx, { unitId: unitA, type: 'REP', entityType: 'Task', entityId: newId() })),
    ).rejects.toThrow(/not in scope/);
  });
});
