// Slice 2a part 3, rule X-10 (RT-1, RT-2): a record type exists only if it is registered in code, and
// the database says the same as the register.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, newId } from '../src';
import { SYSTEM_ACTOR } from '../src/platform/actor';
import { recordSensitiveAccess, writeAudit } from '../src/platform/audit/audit.service';
import { stopSenderBoss } from '../src/platform/jobs';
import { allocateProcessNumber } from '../src/platform/numbering/numbering.service';
import { RECORD_TYPE_COLUMNS, RECORD_TYPE_NAMES, RECORD_TYPES, isRecordType, recordTypeSql } from '../src/platform/registry/record-types';
import { createUnit, createUser, system } from './helpers';

let unit: string;
let user: string;

beforeAll(async () => {
  unit = await createUnit('XGA');
  user = await createUser();
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' ? [] : sources(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

describe('the register of record types', () => {
  it('every type the code names is registered, with its module', () => {
    const named = new Set<string>();
    for (const path of sources(join(import.meta.dirname, '../src')))
      for (const match of readFileSync(path, 'utf8').matchAll(/\b(?:entityType|rootEntityType): '([A-Za-z]+)'/g))
        named.add(match[1] as string);
    expect(named.size).toBeGreaterThan(10);
    expect([...named].filter((name) => !isRecordType(name))).toEqual([]);
    for (const name of RECORD_TYPE_NAMES) expect(RECORD_TYPES[name].module, name).toMatch(/^[a-z]+$/);
  });

  it('RT-2: the checks in the database list exactly the registered names', async () => {
    for (const { table, constraint, nullable } of RECORD_TYPE_COLUMNS) {
      const [schema, name] = table.includes('.') ? (table.split('.') as [string, string]) : (['public', table] as const);
      // The catalogue is readable by the app's own role.
      const rows = await system(
        (tx) => tx.$queryRaw<{ def: string }[]>`
          SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c
            JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
           WHERE n.nspname = ${schema} AND t.relname = ${name} AND c.conname = ${constraint}`,
      );
      expect(rows, `${table}: ${constraint}`).toHaveLength(1);
      const inDatabase = [...(rows[0]?.def ?? '').matchAll(/'([A-Za-z]+)'/g)].map((match) => match[1]);
      expect([...inDatabase].sort(), constraint).toEqual([...RECORD_TYPE_NAMES].sort());
      expect((rows[0]?.def ?? '').includes('IS NULL'), constraint).toBe(nullable);
    }
    // What a new migration would write names every column once.
    expect(recordTypeSql().match(/ADD CONSTRAINT/g)).toHaveLength(RECORD_TYPE_COLUMNS.length);
  });

  it('RT-1: the three writers refuse a type that is not registered, as a programming error', async () => {
    const actor = SYSTEM_ACTOR;
    const made = 'MadeUp' as never;
    await expect(
      system((tx) => writeAudit(tx, actor, { unitId: unit, module: 'admin', entityType: made, entityId: newId(), action: 'UPDATE' })),
    ).rejects.toThrow(/not registered/);
    await expect(
      system((tx) =>
        writeAudit(tx, actor, {
          unitId: unit,
          module: 'admin',
          entityType: 'Unit',
          entityId: unit,
          root: { entityType: made, entityId: unit },
          action: 'UPDATE',
        }),
      ),
    ).rejects.toThrow(/not registered/);
    await expect(
      system((tx) =>
        recordSensitiveAccess(tx, { unitId: unit, userId: user, accessType: 'VIEW_RECORD', entityType: made, entityId: newId() }),
      ),
    ).rejects.toThrow(/not registered/);
    await expect(
      system((tx) => allocateProcessNumber(tx, { unitId: unit, type: 'TSK', entityType: made, entityId: newId() })),
    ).rejects.toThrow(/not registered/);
    // A registered one passes; a sensitive access without a record needs no type.
    await system((tx) => writeAudit(tx, actor, { unitId: unit, module: 'admin', entityType: 'Unit', entityId: unit, action: 'UPDATE' }));
    await system((tx) => recordSensitiveAccess(tx, { unitId: unit, userId: user, accessType: 'EXPORT' }));
  });

  it('written past the writers, the database refuses it', async () => {
    const refused = (statement: Promise<unknown>) =>
      statement.then(
        () => 'accepted',
        (error: unknown) => String((error as { message?: string }).message ?? error),
      );
    expect(
      await refused(
        system(
          (tx) => tx.$executeRaw`
            INSERT INTO audit.entries (id, unit_id, actor_type, actor_label, module, entity_type, entity_id, root_entity_type, root_entity_id, action, request_id)
            VALUES (${newId()}::uuid, ${unit}::uuid, 'SYSTEM', 'test', 'admin', 'MadeUp', ${unit}::uuid, 'Unit', ${unit}::uuid, 'UPDATE', ${newId()}::uuid)`,
        ),
      ),
    ).toMatch(/entries_entity_type_registered/);
    expect(
      await refused(
        system(
          (tx) => tx.$executeRaw`
            INSERT INTO audit.entries (id, unit_id, actor_type, actor_label, module, entity_type, entity_id, root_entity_type, root_entity_id, action, request_id)
            VALUES (${newId()}::uuid, ${unit}::uuid, 'SYSTEM', 'test', 'admin', 'Unit', ${unit}::uuid, 'MadeUp', ${unit}::uuid, 'UPDATE', ${newId()}::uuid)`,
        ),
      ),
    ).toMatch(/entries_root_entity_type_registered/);
    expect(
      await refused(
        system(
          (tx) => tx.$executeRaw`
            INSERT INTO audit.sensitive_access (id, unit_id, user_id, access_type, entity_type, entity_id, request_id)
            VALUES (${newId()}::uuid, ${unit}::uuid, ${user}::uuid, 'VIEW_RECORD', 'MadeUp', ${newId()}::uuid, ${newId()}::uuid)`,
        ),
      ),
    ).toMatch(/sensitive_access_entity_type_registered/);
    await system((tx) => allocateProcessNumber(tx, { unitId: unit, type: 'TSK', entityType: 'Task', entityId: newId() }));
    expect(
      await refused(
        system(
          (tx) => tx.$executeRaw`
            INSERT INTO process_numbers (id, unit_id, number, type, year, seq, entity_type, entity_id)
            SELECT ${newId()}::uuid, unit_id, 'XGA-TSK-0000-99999', type, year, 99999, 'MadeUp', ${newId()}::uuid
              FROM number_sequences WHERE unit_id = ${unit}::uuid AND type = 'TSK' LIMIT 1`,
        ),
      ),
    ).toMatch(/process_numbers_entity_type_registered/);
  });
});
