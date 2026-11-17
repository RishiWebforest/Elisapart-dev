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
        { id: potsdam, type: 'HOTEL', code: 'TPOT', name: 'Test Potsdam', shortName: 'Potsdam' },
        { id: berlin, type: 'HOTEL', code: 'TBER', name: 'Test Berlin', shortName: 'Berlin' },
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
    const result = await owner.query(`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
        AND (c.relname = 'units' OR EXISTS (
          SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'unit_id' AND NOT a.attisdropped))
    `);
    expect(result.rows.length).toBeGreaterThan(0);
    const unprotected = result.rows.filter((r) => !r.relrowsecurity || !r.relforcerowsecurity).map((r) => r.relname);
    expect(unprotected).toEqual([]);
  });
});

describe('row-level security on units', () => {
  it('an actor sees only the units in their scope', async () => {
    const units = await withScope({ kind: 'units', unitIds: [potsdam] }, listUnitsInScope);
    expect(units.map((u) => u.code)).toEqual(['TPOT']);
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
    await central('TCEN');
    await expect(central('TCEX')).rejects.toThrow();
  });

  it('the code must be 2–5 upper-case letters', async () => {
    await expect(
      withScope(systemScope('test'), (tx) =>
        tx.unit.create({ data: { id: newId(), type: 'HOTEL', code: 'pot1', name: 'x', shortName: 'x' } }),
      ),
    ).rejects.toThrow();
  });
});
