// Review of the platform core (settings, process numbers, audit logs): basic behaviour and the
// findings of the static review (P2, P7). A test marked `it.fails` shows a known defect.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  allocateProcessNumber,
  buildAuthContext,
  changeSetting,
  clearGrantCache,
  defineSetting,
  disconnectDb,
  getSetting,
  isAppError,
  newId,
  recordSensitiveAccess,
  setSetting,
  settingByKey,
  updateUnit,
  withScope,
  writeAudit,
  ABSENCE_SETTINGS,
  type Actor,
} from '../src';
import { db } from '../src/db/client';
import { ownerPool } from '../src/testing';
import { assignRole, createUnit, createUser, system } from './helpers';

const owner = ownerPool();
const watcher = ownerPool();
let unitA: string;
let unitB: string;
let admin: Actor;
let adminId: string;
let directorA: string;

beforeAll(async () => {
  unitA = await createUnit('YPA');
  unitB = await createUnit('YPB');
  adminId = await createUser();
  await assignRole(adminId, 'SA');
  admin = { type: 'USER', userId: adminId, label: 'Review Admin' };
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
});
afterAll(async () => {
  await owner.end();
  await watcher.end();
  await disconnectDb();
});

const inUnit = <T>(unitId: string, fn: Parameters<typeof withScope<T>>[1], groupLevel = false) =>
  withScope({ kind: 'units', unitIds: [unitId], groupLevel }, fn);

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until some backend of this database is blocked by the backend `holderPid`. */
async function waitUntilBlockedBy(holderPid: number): Promise<void> {
  for (let i = 0; i < 250; i += 1) {
    const { rows } = await watcher.query<{ blocked: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.datname = current_database() AND $1 = ANY (pg_blocking_pids(a.pid))) AS blocked`,
      [holderPid],
    );
    if (rows[0]?.blocked) return;
    await pause(20);
  }
  throw new Error(`no backend became blocked by ${holderPid}`);
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('settings', () => {
  const minutes = defineSetting({
    key: `review.minutes.${newId()}`,
    schema: z.number().int().min(1).max(240),
    default: 15,
    overridePolicy: 'UNIT_ANY',
    source: 'test',
  });
  const centralOnly = defineSetting({
    key: `review.central.${newId()}`,
    schema: z.boolean(),
    default: true,
    overridePolicy: 'CENTRAL_ONLY',
    source: 'test',
  });

  it('the unit value beats the central value, which beats the default', async () => {
    expect(await system((tx) => getSetting(tx, minutes, { unitId: unitA }))).toBe(15);
    await system((tx) => setSetting(tx, admin, minutes, 30, { effectiveFrom: new Date(Date.now() - 60_000) }));
    expect(await system((tx) => getSetting(tx, minutes, { unitId: unitA }))).toBe(30);
    await system((tx) => setSetting(tx, admin, minutes, 45, { unitId: unitA, effectiveFrom: new Date(Date.now() - 30_000) }));
    expect(await system((tx) => getSetting(tx, minutes, { unitId: unitA }))).toBe(45);
    expect(await system((tx) => getSetting(tx, minutes, { unitId: unitB }))).toBe(30);
    expect(await system((tx) => getSetting(tx, minutes))).toBe(30);
  });

  it('a CENTRAL_ONLY key cannot get a unit value, and a unit read of it gives the central value', async () => {
    await expect(system((tx) => setSetting(tx, admin, centralOnly, false, { unitId: unitA }))).rejects.toMatchObject({
      code: 'SETTING_POLICY_VIOLATION',
      status: 422,
    });
    await system((tx) => setSetting(tx, admin, centralOnly, false));
    expect(await system((tx) => getSetting(tx, centralOnly, { unitId: unitA }))).toBe(false);
  });

  it('an unknown key is 404 NOT_FOUND', () => {
    expect(() => settingByKey(`review.unknown.${newId()}`)).toThrow(expect.objectContaining({ code: 'NOT_FOUND', status: 404 }));
  });

  it('a value outside its definition is refused: below the minimum, above the maximum, wrong type; the boundaries are accepted', async () => {
    const definition = defineSetting({
      key: `review.bounds.${newId()}`,
      schema: z.number().int().min(1).max(240),
      default: 15,
      overridePolicy: 'UNIT_ANY',
      source: 'test',
    });
    for (const bad of [0, 241, -1, 1.5, '15', null, true, { n: 5 }]) {
      await expect(system((tx) => setSetting(tx, admin, definition, bad as never))).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        status: 400,
      });
    }
    expect(await system((tx) => tx.setting.count({ where: { key: definition.key } }))).toBe(0);
    const base = Date.now() - 10_000;
    await system((tx) => setSetting(tx, admin, definition, 1, { effectiveFrom: new Date(base) }));
    expect(await system((tx) => getSetting(tx, definition))).toBe(1);
    await system((tx) => setSetting(tx, admin, definition, 240, { effectiveFrom: new Date(base + 1000) }));
    expect(await system((tx) => getSetting(tx, definition))).toBe(240);
  });

  it('every change is a new row; the earlier value stays readable at its time', async () => {
    const definition = defineSetting({
      key: `review.history.${newId()}`,
      schema: z.number().int(),
      default: 0,
      overridePolicy: 'UNIT_ANY',
      source: 'test',
    });
    const first = new Date(Date.now() - 60_000);
    const second = new Date(Date.now() - 30_000);
    await system((tx) => setSetting(tx, admin, definition, 1, { effectiveFrom: first, reason: 'first' }));
    await system((tx) => setSetting(tx, admin, definition, 2, { effectiveFrom: second, reason: 'second' }));
    expect(await system((tx) => getSetting(tx, definition))).toBe(2);
    expect(await system((tx) => getSetting(tx, definition, { at: new Date(first.getTime() + 1000) }))).toBe(1);
    const rows = await system((tx) => tx.setting.findMany({ where: { key: definition.key }, orderBy: { effectiveFrom: 'asc' } }));
    expect(rows.map((r) => [r.value, r.reason])).toEqual([
      [1, 'first'],
      [2, 'second'],
    ]);
  });

  it("a hotel-scoped person can neither read nor change another hotel's value", async () => {
    const adminCtx = await buildAuthContext(adminId);
    await changeSetting(adminCtx, ABSENCE_SETTINGS.colleagueDisplay.key, { unitId: unitB, value: 'ABSENT' });
    // Read: in hotel A's scope hotel B's row is invisible; the lookup falls back to the central value.
    expect(await inUnit(unitA, (tx) => tx.setting.count({ where: { key: ABSENCE_SETTINGS.colleagueDisplay.key, unitId: unitB } }))).toBe(0);
    expect(await inUnit(unitA, (tx) => getSetting(tx, ABSENCE_SETTINGS.colleagueDisplay, { unitId: unitB }))).toBe('SICK');
    // Write: refused as an AppError (403 or 404), and hotel B's value is unchanged.
    const directorCtx = await buildAuthContext(directorA);
    const error = await changeSetting(directorCtx, ABSENCE_SETTINGS.colleagueDisplay.key, { unitId: unitB, value: 'SICK' }).catch(
      (e: unknown) => e,
    );
    expect(isAppError(error)).toBe(true);
    expect([403, 404]).toContain((error as { status: number }).status);
    expect(await system((tx) => getSetting(tx, ABSENCE_SETTINGS.colleagueDisplay, { unitId: unitB }))).toBe('ABSENT');
    // Their own hotel works.
    expect(await changeSetting(directorCtx, ABSENCE_SETTINGS.colleagueDisplay.key, { unitId: unitA, value: 'ABSENT' })).toEqual({
      key: ABSENCE_SETTINGS.colleagueDisplay.key,
      unitId: unitA,
      value: 'ABSENT',
    });
  });
});

describe('process numbers', () => {
  const issue = (unitId: string, type: 'REP' | 'VAC' | 'TSK', at: Date) =>
    system((tx) => allocateProcessNumber(tx, { unitId, type, entityType: 'Review', entityId: newId(), at }));

  it('20 parallel allocations are unique and gap-free', async () => {
    const at = new Date('2040-05-01T10:00:00Z');
    const numbers = await Promise.all(Array.from({ length: 20 }, () => issue(unitA, 'TSK', at)));
    expect([...numbers].sort()).toEqual(Array.from({ length: 20 }, (_, i) => `YPA-TSK-2040-${String(i + 1).padStart(5, '0')}`));
  });

  it('counts separately per unit, type and year', async () => {
    const at = new Date('2041-05-01T10:00:00Z');
    expect(await issue(unitA, 'REP', at)).toBe('YPA-REP-2041-00001');
    expect(await issue(unitA, 'REP', at)).toBe('YPA-REP-2041-00002');
    expect(await issue(unitA, 'VAC', at)).toBe('YPA-VAC-2041-00001');
    expect(await issue(unitB, 'REP', at)).toBe('YPB-REP-2041-00001');
    expect(await issue(unitA, 'REP', new Date('2042-05-01T10:00:00Z'))).toBe('YPA-REP-2042-00001');
    expect(await issue(unitA, 'REP', at)).toBe('YPA-REP-2041-00003');
  });

  it('a rolled-back allocation gives its number back, also in the middle of a year', async () => {
    const at = new Date('2043-05-01T10:00:00Z');
    expect(await issue(unitB, 'VAC', at)).toBe('YPB-VAC-2043-00001');
    await expect(
      system(async (tx) => {
        await allocateProcessNumber(tx, { unitId: unitB, type: 'VAC', entityType: 'Review', entityId: newId(), at });
        throw new Error('record failed');
      }),
    ).rejects.toThrow('record failed');
    expect(await issue(unitB, 'VAC', at)).toBe('YPB-VAC-2043-00002');
  });

  // KNOWN-ISSUE: a process number can carry a hotel code that is replaced while the number is issued
  it.fails('P2: a number issued while a code change commits carries the code that ends up fixed', async () => {
    const unit = await createUnit('YPC');
    const t1 = await owner.connect();
    let number: string;
    try {
      await t1.query('BEGIN');
      await t1.query(`SELECT set_config('app.scope', 'system', true)`);
      const [backend] = (await t1.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows;
      if (!backend) throw new Error('no backend pid');
      const pid = backend.pid;
      await t1.query(`UPDATE units SET code = 'YPD' WHERE id = $1`, [unit]);
      // T2 reads the code (still YPC for it) and then waits for T1's row lock.
      const pending = issue(unit, 'REP', new Date('2044-05-01T10:00:00Z'));
      await waitUntilBlockedBy(pid);
      await t1.query('COMMIT');
      number = await pending;
    } finally {
      t1.release();
    }
    const after = await system((tx) => tx.unit.findUniqueOrThrow({ where: { id: unit }, select: { code: true, codeFixedAt: true } }));
    expect(after.codeFixedAt).not.toBeNull();
    expect(number).toBe(`${after.code}-REP-2044-00001`);
  });

  // KNOWN-ISSUE: a code change racing the first process number answers 500 instead of 409 UNIT_CODE_FIXED
  it.fails('P2: changing the code while the first number commits is 409 UNIT_CODE_FIXED, not an unmapped error', async () => {
    const unit = await createUnit('YPE');
    // The factory creates the unit without bumping rights versions; drop cached grants so the SA sees it.
    clearGrantCache();
    const ctx = await buildAuthContext(adminId);
    const { version } = await system((tx) => tx.unit.findUniqueOrThrow({ where: { id: unit }, select: { version: true } }));
    const gate = deferred();
    const holder = deferred<number>();
    const numbering = system(async (tx) => {
      await allocateProcessNumber(tx, { unitId: unit, type: 'REP', entityType: 'Review', entityId: newId() });
      const [backend] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      if (!backend) throw new Error('no backend pid');
      holder.resolve(backend.pid);
      await gate.promise;
    });
    const pid = await holder.promise;
    // updateUnit reads code_fixed_at (still null for it), then waits for the trigger's row lock.
    const change = updateUnit(ctx, unit, { version, code: 'YPF' }).catch((e: unknown) => e);
    await Promise.race([
      waitUntilBlockedBy(pid),
      change.then((outcome) => {
        throw new Error(`updateUnit settled before reaching the row lock: ${String(outcome)}`);
      }),
    ]);
    gate.resolve();
    await numbering;
    const error = await change;
    expect(error).toMatchObject({ code: 'UNIT_CODE_FIXED', status: 409 });
  });
});

describe('audit logs', () => {
  const entry = () => ({
    unitId: unitA,
    module: 'admin',
    entityType: 'Unit',
    entityId: newId(),
    action: 'UPDATE' as const,
    changes: [],
  });

  it('the app role can neither update nor delete in any of the three logs', async () => {
    const eventId = newId();
    await system(async (tx) => {
      await writeAudit(tx, admin, entry());
      await recordSensitiveAccess(tx, {
        unitId: unitA,
        userId: adminId,
        accessType: 'VIEW_RECORD',
        entityType: 'Unit',
        entityId: newId(),
      });
      await tx.securityEvent.create({ data: { id: eventId, type: 'LOGIN_FAILED' } });
    });
    const refused = [
      () => system((tx) => tx.auditEntry.updateMany({ data: { reason: 'x' } })),
      () => system((tx) => tx.auditEntry.deleteMany({})),
      () => system((tx) => tx.sensitiveAccess.updateMany({ data: { viaDelegation: true } })),
      () => system((tx) => tx.sensitiveAccess.deleteMany({})),
      () => system((tx) => tx.securityEvent.updateMany({ data: { suspicious: true } })),
      () => system((tx) => tx.securityEvent.deleteMany({})),
    ];
    for (const attempt of refused) await expect(attempt()).rejects.toThrow(/permission denied/);
    expect(await system((tx) => tx.securityEvent.count({ where: { id: eventId } }))).toBe(1);
  });

  it('the app role cannot TRUNCATE a log', async () => {
    for (const table of ['entries', 'sensitive_access', 'security_events']) {
      await expect(
        system(async (tx) => {
          await tx.$executeRawUnsafe(`TRUNCATE audit.${table}`);
          throw new Error('TRUNCATE went through');
        }),
      ).rejects.toThrow(/permission denied/);
    }
  });

  // KNOWN-ISSUE: audit.security_events has no row-level security
  it.fails('P7: with an empty scope the app role reads no security event', async () => {
    const id = newId();
    await system((tx) => tx.securityEvent.create({ data: { id, type: 'LOGIN_FAILED', emailAttempted: 'someone@example.test' } }));
    expect(await withScope({ kind: 'units', unitIds: [] }, (tx) => tx.securityEvent.count({ where: { id } }))).toBe(0);
    expect(await db().securityEvent.count({ where: { id } })).toBe(0);
  });

  // KNOWN-ISSUE: the audit logs' append-only triggers do not stop TRUNCATE by the owner role
  it.fails('P7: even the owner role cannot TRUNCATE a log (checked inside a rolled-back transaction)', async () => {
    await system((tx) => writeAudit(tx, admin, entry()));
    const refused: Record<string, boolean> = {};
    for (const table of ['entries', 'sensitive_access', 'security_events']) {
      const client = await owner.connect();
      try {
        await client.query('BEGIN');
        refused[table] = await client.query(`TRUNCATE audit.${table}`).then(
          () => false,
          () => true,
        );
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    }
    expect(refused).toEqual({ entries: true, sensitive_access: true, security_events: true });
  });
});
