// Hotel isolation (architecture §3). These tests are the reason the app role exists: if any of them
// fails, one hotel can see another hotel's data.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, listUnitsInScope, newId, systemScope, withScope } from '../src';
import { db } from '../src/db/client';
import { ownerPool, ownerQuery } from '../src/testing';

const potsdam = newId();
const berlin = newId();
const owner = ownerPool();

beforeAll(async () => {
  await withScope(systemScope('test setup'), (tx) =>
    tx.unit.createMany({
      data: [
        { id: potsdam, type: 'HOTEL', code: 'TPA', name: 'Test Potsdam', shortName: 'Potsdam' },
        { id: berlin, type: 'HOTEL', code: 'TBA', name: 'Test Berlin', shortName: 'Berlin' },
      ],
    }),
  );
});

afterAll(async () => {
  await owner.end();
  await disconnectDb();
});

describe('database roles', () => {
  it('the app role is not a superuser, cannot bypass RLS and owns no table', async () => {
    const role = await owner.query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'elisapart_app'`);
    expect(role.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    const owned = await owner.query(`SELECT count(*)::int AS n FROM pg_tables WHERE tableowner = 'elisapart_app'`);
    expect(owned.rows[0].n).toBe(0);
  });

  it('the app connects as elisapart_app', async () => {
    const rows = await db().$queryRaw<{ current_user: string }[]>`SELECT current_user`;
    expect(rows[0]?.current_user).toBe('elisapart_app');
  });

  it('every table with a unit_id column, and units itself, has row-level security enabled and forced', async () => {
    // All our schemas; partitions are checked separately below. pgboss has no tenant data.
    const result = await owner.query(`
      SELECT n.nspname || '.' || c.relname AS name, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('public', 'audit') AND c.relkind IN ('r', 'p') AND NOT c.relispartition
        AND (c.relname = 'units' OR EXISTS (
          SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'unit_id' AND NOT a.attisdropped))
    `);
    expect(result.rows.length).toBeGreaterThan(0);
    const unprotected = result.rows.filter((r) => !r.relrowsecurity || !r.relforcerowsecurity).map((r) => r.name);
    expect(unprotected).toEqual([]);
  });

  it('the app role has no rights on log partitions: rows are reachable only through the parent table', async () => {
    const result = await owner.query(`
      SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'audit_parts' AND c.relkind = 'r'
        AND (has_table_privilege('elisapart_app', c.oid, 'SELECT') OR has_table_privilege('elisapart_app', c.oid, 'INSERT'))
    `);
    expect(result.rows).toEqual([]);
    const usage = await owner.query(`SELECT has_schema_privilege('elisapart_app', 'audit_parts', 'USAGE') AS u`);
    expect(usage.rows[0].u).toBe(false);
  });
});

describe('row-level security on units', () => {
  it('an actor sees only the units in their scope', async () => {
    const units = await withScope({ kind: 'units', unitIds: [potsdam] }, listUnitsInScope);
    expect(units.map((u) => u.code)).toEqual(['TPA']);
  });

  it('row-level security is forced: even the owner sees no rows without a scope', async () => {
    const result = await owner.query('SELECT count(*)::int AS n FROM units');
    expect(result.rows[0].n).toBe(0);
  });

  it('no scope set means no rows, not all rows', async () => {
    const rows = await db().unit.findMany();
    expect(rows).toEqual([]);
  });

  it('an empty unit list sees nothing', async () => {
    expect(await withScope({ kind: 'units', unitIds: [] }, listUnitsInScope)).toEqual([]);
  });

  it("another hotel's row can't be changed: the update finds nothing", async () => {
    const result = await withScope({ kind: 'units', unitIds: [potsdam] }, (tx) =>
      tx.unit.updateMany({ where: { id: berlin }, data: { name: 'changed' } }),
    );
    expect(result.count).toBe(0);
    const check = await ownerQuery<{ name: string }>(owner, 'SELECT name FROM units WHERE id = $1', [berlin]);
    expect(check[0]?.name).toBe('Test Berlin');
  });

  it("a row for a unit outside the scope can't be inserted", async () => {
    await expect(
      withScope({ kind: 'units', unitIds: [potsdam] }, (tx) =>
        tx.unit.create({ data: { id: newId(), type: 'HOTEL', code: 'TXX', name: 'x', shortName: 'x' } }),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('the scope ends with the transaction (pooled connections forget it)', async () => {
    await withScope({ kind: 'units', unitIds: [potsdam, berlin] }, listUnitsInScope);
    const after = await db().$queryRaw<{ s: string | null }[]>`SELECT current_setting('app.unit_ids', true) AS s`;
    expect(after[0]?.s ?? '').toBe('');
  });

  it('a malformed unit ID is refused before it reaches the database', async () => {
    await expect(withScope({ kind: 'units', unitIds: ["x'}"] }, listUnitsInScope)).rejects.toThrow();
  });
});

describe('group level', () => {
  const groupLevel = (scope: Parameters<typeof withScope>[0]) =>
    withScope(scope, async (tx) => (await tx.$queryRaw<{ g: boolean }[]>`SELECT app.group_level() AS g`)[0]?.g);

  it('is off unless the scope says so; system scope counts as group level', async () => {
    expect(await groupLevel({ kind: 'units', unitIds: [potsdam] })).toBe(false);
    expect(await groupLevel({ kind: 'units', unitIds: [potsdam], groupLevel: true })).toBe(true);
    expect(await groupLevel(systemScope('test'))).toBe(true);
  });
});

describe('unit rules in the database', () => {
  it('the code is fixed once code_fixed_at is set', async () => {
    await withScope(systemScope('test'), (tx) => tx.unit.update({ where: { id: potsdam }, data: { codeFixedAt: new Date() } }));
    await expect(withScope(systemScope('test'), (tx) => tx.unit.update({ where: { id: potsdam }, data: { code: 'TPX' } }))).rejects.toThrow(
      /UNIT_CODE_FIXED/,
    );
  });

  it('there is only one Central unit', async () => {
    const central = (code: string) =>
      withScope(systemScope('test'), (tx) => tx.unit.create({ data: { id: newId(), type: 'CENTRAL', code, name: code, shortName: code } }));
    // Another test file may already have created it; the rule is that a second one is refused.
    const existing = await withScope(systemScope('test'), (tx) => tx.unit.count({ where: { type: 'CENTRAL' } }));
    if (existing === 0) await central('TCE');
    await expect(central('TCX')).rejects.toThrow();
  });

  it('the code must be exactly three upper-case letters', async () => {
    await expect(
      withScope(systemScope('test'), (tx) =>
        tx.unit.create({ data: { id: newId(), type: 'HOTEL', code: 'pot1', name: 'x', shortName: 'x' } }),
      ),
    ).rejects.toThrow();
  });
});

describe('database times', () => {
  it('the app reads times written by the database correctly, whatever the server’s time zone', async () => {
    const rows = await withScope(
      systemScope('test'),
      (tx) => tx.$queryRaw<{ now: Date; zone: string }[]>`SELECT now() AS now, current_setting('TimeZone') AS zone`,
    );
    expect(rows[0]?.zone).toBe('UTC');
    expect(Math.abs((rows[0]?.now.getTime() ?? 0) - Date.now())).toBeLessThan(5_000);
  });
});
