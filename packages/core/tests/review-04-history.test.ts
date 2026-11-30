// Review 04, its probes as marked tests (decision 8 of the review, 30 Nov 2026). Each asserts the correct
// behaviour and is marked as an expected failure until its fix; a fix takes the mark off and changes
// nothing else in the test. Report: docs/reviews/2026-11-30-review-04-review-03-fixes-and-build-step-2.md.
// Probes: history.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  assignRole as grantRole,
  buildAuthContext,
  clearGrantCache,
  disconnectDb,
  endRoleAssignment,
  grantRight,
  newId,
  recordHistoryPage,
} from '../src';
import { assignRole, createUnit, createUser, system } from './helpers';

const out = (line: string) => {
  if (process.env.R4_OUT) appendFileSync(process.env.R4_OUT, `${line}\n`);
};
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);

let unitA: string;
let unitB: string;
let sa: string;
const roleIds = new Map<string, string>();

beforeAll(async () => {
  unitA = await createUnit('ZQA');
  unitB = await createUnit('ZQB');
  sa = await createUser();
  await assignRole(sa, 'SA');
  const roles = await system((tx) => tx.role.findMany({ select: { id: true, key: true } }));
  for (const r of roles) roleIds.set(r.key, r.id);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await disconnectDb();
});

describe('P1', () => {
  it.fails('P1 account history does not show hotel B entries to a reader who directs A and is only EMP in B', async () => {
    const reader = await createUser();
    await assignRole(reader, 'LA', unitA);
    await assignRole(reader, 'EMP', unitB);
    await grantRight(await buildAuthContext(sa), { stepUpAt: new Date() }, reader, newId(), {
      permissionKey: 'admin.users_view',
      effect: 'GRANT',
      recordScope: 'ALL',
      scopeType: 'UNIT',
      scopeUnitId: unitA,
      reason: 'probe',
    });
    const x = await createUser();
    const saCtx = await buildAuthContext(sa);
    const inA = await grantRole(saCtx, { stepUpAt: null }, x, newId(), {
      roleId: roleIds.get('EMP') ?? '',
      scopeType: 'UNIT',
      scopeUnitId: unitA,
    });
    const inB = await grantRole(saCtx, { stepUpAt: null }, x, newId(), {
      roleId: roleIds.get('EMP') ?? '',
      scopeType: 'UNIT',
      scopeUnitId: unitB,
    });
    await endRoleAssignment(saCtx, x, inB.id, { reason: 'probe' });
    clearGrantCache();
    let page;
    try {
      page = await recordHistoryPage(await buildAuthContext(reader), 'User', x);
    } catch (e) {
      throw new Error(`setup: reader could not open X history: ${code(e)}`);
    }
    const units = page.entries.map(
      (e) =>
        `${e.entityId === inA.id ? 'A-assign' : e.entityId === inB.id ? 'B-assign' : e.entity}:${e.unitId === unitA ? 'A' : e.unitId === unitB ? 'B' : e.unitId}:${e.action}`,
    );
    out(`P1 entries: ${units.join(', ')}`);
    expect(
      page.entries.some((e) => e.unitId === unitA),
      `control: A entry present; got ${units.join(', ')}`,
    ).toBe(true);
    const bEntries = page.entries.filter((e) => e.unitId === unitB);
    expect(bEntries.length, `P1 entries of hotel B visible to reader: ${units.join(', ')}`).toBe(0);
  });
});
