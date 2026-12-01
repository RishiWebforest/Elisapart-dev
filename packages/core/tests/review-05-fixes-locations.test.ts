// Review 05 fixes, part 4a (docs/plans/review-05-fixes.md): the points of apartments and areas the review only
// reported (F-37), each shown by a test. The probes of F-24 are E9 to E11 in review-05-e.test.ts.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createLocation,
  disconnectDb,
  getLocation,
  locationChoices,
  newId,
  pickLocations,
  setUnitDepartment,
  updateLocation,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, system } from './helpers';

const pool = ownerPool();
const tag = Date.now().toString(36).slice(-5);
let hotel: string;
let other: string;
let superAdmin: string;
let director: string;
let employee: string;
let outsider: string;
let lobby: string;
const as = (userId: string) => buildAuthContext(userId);

beforeAll(async () => {
  hotel = await createUnit('WHA');
  other = await createUnit('WHB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', hotel);
  employee = await createUser();
  await assignRole(employee, 'EMP', hotel);
  outsider = await createUser();
  await assignRole(outsider, 'EMP', other);
  clearGrantCache();
  lobby = (await system((tx) => tx.masterValue.findFirstOrThrow({ where: { listKey: 'area-type', code: 'lobby' }, select: { id: true } })))
    .id;
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('review 05 fixes, apartments and areas: reported points (F-37)', () => {
  it('a new number renames an apartment whose name was its number; a name of its own stays', async () => {
    const plain = await createLocation(await as(director), newId(), { unitId: hotel, kind: 'APARTMENT', number: `7.01-${tag}` });
    const renamed = await updateLocation(await as(director), plain.id, { version: plain.version, number: `7.02-${tag}` });
    expect(renamed).toMatchObject({ number: `7.02-${tag}`, name: `7.02-${tag}` });
    const named = await createLocation(await as(director), newId(), {
      unitId: hotel,
      kind: 'APARTMENT',
      number: `8.01-${tag}`,
      name: `Turmsuite ${tag}`,
    });
    const kept = await updateLocation(await as(director), named.id, { version: named.version, number: `8.02-${tag}` });
    expect(kept).toMatchObject({ number: `8.02-${tag}`, name: `Turmsuite ${tag}` });
  });

  it('the picker lists apartments first, then areas, each by name, across its pages', async () => {
    await createLocation(await as(director), newId(), { unitId: hotel, kind: 'AREA', name: `A-Bereich ${tag}`, areaTypeId: lobby });
    await createLocation(await as(director), newId(), { unitId: hotel, kind: 'APARTMENT', number: `Z9-${tag}` });
    const labels: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await pickLocations(await as(employee), hotel, { q: tag, limit: 2, ...(cursor ? { cursor } : {}) });
      labels.push(...page.items.map((item) => `${item.kind}:${item.label}`));
      cursor = page.nextCursor;
    } while (cursor);
    const kinds = labels.map((label) => label.split(':')[0]);
    expect(kinds.indexOf('AREA')).toBeGreaterThan(kinds.lastIndexOf('APARTMENT'));
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('the note buttons follow the rule of the server (LC-5): the director, who may write notes, gets them', async () => {
    const place = await createLocation(await as(director), newId(), { unitId: hotel, kind: 'APARTMENT', number: `N1-${tag}` });
    expect((await getLocation(await as(director), place.id)).may.notes).toBe(true);
  });

  it("the sheet's choices come with the page's own right: people who work in the hotel and its departments", async () => {
    const department = await createDepartment(await as(superAdmin), newId(), {
      code: `H${tag}`.toUpperCase().slice(0, 10),
      name: `Haustechnik ${tag}`,
    });
    await setUnitDepartment(await as(superAdmin), hotel, department.id, true);
    const name = async (userId: string) =>
      (await system((tx) => tx.user.findUniqueOrThrow({ where: { id: userId }, select: { displayName: true } }))).displayName;
    // Searched by name, as the sheet does.
    expect((await locationChoices(await as(director), hotel, await name(employee))).people.map((p) => p.userId)).toContain(employee);
    expect((await locationChoices(await as(director), hotel, await name(outsider))).people.map((p) => p.userId)).not.toContain(outsider);
    const choices = await locationChoices(await as(director), hotel);
    expect(choices.departments.map((d) => d.id)).toContain(department.id);
    await expect(locationChoices(await as(employee), hotel)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('the migration carries a right for the whole technology module over to keeping locations', async () => {
    const holder = await createUser();
    await assignRole(holder, 'EMP', hotel);
    const id = newId();
    await ownerQuery(
      pool,
      `INSERT INTO permission_overrides (id, user_id, module, effect, record_scope, scope_type, scope_unit_id, reason, granted_by_id)
       VALUES ($1, $2, 'technology', 'GRANT', 'ALL', 'UNIT', $3, 'Technik für das Haus', $4)`,
      [id, holder, hotel, superAdmin],
    );
    const sql = readFileSync(join(__dirname, '../prisma/migrations/20261202120000_review_05_locations/migration.sql'), 'utf8');
    await ownerQuery(pool, sql);
    await ownerQuery(pool, sql);
    const twins = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM permission_overrides WHERE user_id = $1 AND permission_key = 'admin.locations_manage' AND scope_unit_id = $2`,
      [holder, hotel],
    );
    expect(twins[0]?.n).toBe(1);
    clearGrantCache();
    expect((await as(holder)).grants.units.get(hotel)?.has('admin.locations_manage')).toBe(true);
  });
});
