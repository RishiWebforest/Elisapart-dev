// Review of the catalogue seed, finding R7: a permission that becomes sensitive in a later release.
// The catalogue file is not edited: the test flips the flag on the loaded catalogue object, runs the
// real seed as the owner, and puts both back afterwards (flag and seed again).
// Tests marked it.fails reproduce a defect: they assert the correct behaviour and fail today.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, loadEffectiveGrants, newId } from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { permissionByKey } from '../src/platform/rights/catalogue';
import { seedCatalogue } from '../src/platform/rights/seed';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, system } from './helpers';

const KEY = 'roster.edit';
const definition = permissionByKey(KEY) as unknown as { sensitive: boolean };
const ownerUrl = () => {
  const url = process.env.DATABASE_OWNER_URL;
  if (!url) throw new Error('DATABASE_OWNER_URL is not set');
  return url;
};
const pool = ownerPool();

let unitA: string;
let holder: string;
let overrideId: string;

beforeAll(async () => {
  unitA = await createUnit('QSA');
  const grantor = await createUser();
  await assignRole(grantor, 'SA');
  holder = await createUser();
  await assignRole(holder, 'EMP', unitA);
  overrideId = newId();
  // An ordinary right given without an end date while the key was not sensitive.
  await system((tx) =>
    tx.permissionOverride.create({
      data: {
        id: overrideId,
        userId: holder,
        permissionKey: KEY,
        effect: 'GRANT',
        recordScope: 'ALL',
        scopeType: 'UNIT',
        scopeUnitId: unitA,
        grantedById: grantor,
      },
    }),
  );
});

afterAll(async () => {
  definition.sensitive = false;
  await seedCatalogue(ownerUrl());
  const [row] = await ownerQuery<{ sensitive: boolean }>(pool, 'SELECT sensitive FROM permissions WHERE key = $1', [KEY]);
  if (row?.sensitive !== false) throw new Error('could not restore the catalogue row');
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('R7: a key that becomes sensitive', () => {
  // KNOWN-ISSUE: after a key becomes sensitive, existing open-ended individual grants of it keep counting
  it.fails('an open-ended individual grant does not keep counting once its key is sensitive', async () => {
    expect(definition.sensitive).toBe(false);
    expect((await loadEffectiveGrants(holder)).units.get(unitA)?.has(KEY)).toBe(true);

    // The next release marks the key sensitive; the deploy runs the seed.
    definition.sensitive = true;
    await seedCatalogue(ownerUrl());
    const [seeded] = await ownerQuery<{ sensitive: boolean }>(pool, 'SELECT sensitive FROM permissions WHERE key = $1', [KEY]);
    expect(seeded?.sensitive).toBe(true);

    // A new open-ended grant is refused now …
    await expect(
      system((tx) =>
        tx.permissionOverride.create({
          data: {
            id: newId(),
            userId: holder,
            permissionKey: KEY,
            effect: 'GRANT',
            recordScope: 'ALL',
            scopeType: 'UNIT',
            scopeUnitId: unitA,
            reason: 'x',
            grantedById: holder,
          },
        }),
      ),
    ).rejects.toThrow(/END_DATE_REQUIRED/);

    // … so the old one must have been given an end, or must no longer count.
    const [old] = await ownerQuery<{ valid_to: Date | null; revoked_at: Date | null }>(
      pool,
      'SELECT valid_to, revoked_at FROM permission_overrides WHERE id = $1',
      [overrideId],
    );
    const stillCounts = (await loadEffectiveGrants(holder)).units.get(unitA)?.has(KEY) ?? false;
    expect({ endless: old?.valid_to === null && old.revoked_at === null, stillCounts }).not.toEqual({ endless: true, stillCounts: true });
  });
});
