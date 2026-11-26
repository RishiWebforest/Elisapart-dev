// The sweep of the fix round for review 03 (decision 6): every function in accounts, rights, roles and
// support access that checks something and then writes takes its lock before the first read
// (AGENT.md §4, platform/locks.ts). Each test sends two conflicting requests at the same moment, for
// several rounds: one counts, the other gets its declared answer, never a database error, and the
// stored state is one the rules allow. Run once with the locks switched off (26 Nov 2026): five of the
// eight tests fail then (deactivate and reactivate, invitation, role switched on, the same "give role"
// twice, support access ended twice); the other three pass either way and record the declared answers.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  assignRole as grantRole,
  buildAuthContext,
  clearGrantCache,
  createRole,
  deactivateAccount,
  disconnectDb,
  endSupportAccess,
  grantRight,
  grantSupportAccess,
  newId,
  reactivateAccount,
  reactivateRole,
  deactivateRole,
  resendInvitation,
  restoreDefaultProfile,
  revokeRight,
  setRolePermissions,
  updateAccount,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { assignRole, createUnit, createUser, dayFromToday, system } from './helpers';

const ROUNDS = 8;
const fresh = () => ({ stepUpAt: new Date() });
const stale = { stepUpAt: null };
const code = (error: unknown) =>
  error instanceof AppError
    ? error.code
    : `non-app-error: ${String((error as { code?: unknown }).code ?? '')} ${String(error).replace(/\s+/g, ' ').slice(-150)}`;
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
/** Two requests at the same moment, each with a context of its own; the answers sorted. */
const both = async (one: () => Promise<unknown>, two: () => Promise<unknown>) =>
  (await Promise.all([answer(one()), answer(two())])).sort().join('+');

let unitA: string;
let superAdmin: string;
const roleIds = new Map<string, string>();
const role = (key: string) => roleIds.get(key) as string;
const sa = () => buildAuthContext(superAdmin);

beforeAll(async () => {
  unitA = await createUnit('XSA');
  for (const r of await system((tx) => tx.role.findMany({ select: { id: true, key: true } }))) roleIds.set(r.key, r.id);
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  await assignRole(await createUser(), 'SA');
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

const account = (userId: string) => system((tx) => tx.user.findUniqueOrThrow({ where: { id: userId } }));
async function employee(): Promise<string> {
  const user = await createUser();
  await assignRole(user, 'EMP', unitA);
  return user;
}

describe('sweep: one account', () => {
  it('two corrections with the same version: one counts, the other is told of the conflict', async () => {
    const outcomes: string[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const user = await employee();
      const { version } = await account(user);
      const [one, two] = [await sa(), await sa()];
      outcomes.push(
        await both(
          () => updateAccount(one, user, { version, firstName: 'Erste' }),
          () => updateAccount(two, user, { version, lastName: 'Zweite' }),
        ),
      );
      const after = await account(user);
      expect(after.version).toBe(version + 1);
    }
    expect([...new Set(outcomes)]).toEqual(['VERSION_CONFLICT+ok']);
  });

  it('deactivated twice, then reactivated twice: each time one counts and the other is told the state', async () => {
    const outcomes: string[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const user = await employee();
      const [one, two] = [await sa(), await sa()];
      outcomes.push(
        await both(
          () => deactivateAccount(one, user, { reason: 'Sweep' }),
          () => deactivateAccount(two, user, { reason: 'Sweep' }),
        ),
      );
      const [three, four] = [await sa(), await sa()];
      outcomes.push(
        await both(
          () => reactivateAccount(three, user, { reason: 'Sweep' }),
          () => reactivateAccount(four, user, { reason: 'Sweep' }),
        ),
      );
      expect((await account(user)).status).not.toBe('DEACTIVATED');
    }
    expect([...new Set(outcomes)]).toEqual(['INVALID_STATE+ok']);
  });

  it('an invitation sent again twice at the same moment goes out once', async () => {
    const outcomes: string[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const user = await employee();
      await system((tx) => tx.user.update({ where: { id: user }, data: { status: 'INVITED', invitedAt: null } }));
      const [one, two] = [await sa(), await sa()];
      outcomes.push(
        await both(
          () => resendInvitation(one, user),
          () => resendInvitation(two, user),
        ),
      );
    }
    expect([...new Set(outcomes)]).toEqual(['RESEND_TOO_SOON+ok']);
  });
});

describe('sweep: roles and individual rights', () => {
  const custom = async () => {
    const id = newId();
    const created = await createRole(await sa(), id, {
      name: `Sweep Rolle ${id.slice(-8)}`,
      basedOnRoleId: role('AST'),
      permissionKeys: ['technology.ticket_view'],
    });
    return { id, version: created.version };
  };

  it('the rights of a custom role changed twice with the same version: one counts, the other is told of the conflict', async () => {
    const outcomes: string[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const { id, version } = await custom();
      const [one, two] = [await sa(), await sa()];
      outcomes.push(
        await both(
          () => setRolePermissions(one, id, { version, permissionKeys: ['technology.ticket_view', 'notices.read'] }),
          () => setRolePermissions(two, id, { version, permissionKeys: [] }),
        ),
      );
      expect((await system((tx) => tx.role.findUniqueOrThrow({ where: { id } }))).version).toBe(version + 1);
    }
    expect([...new Set(outcomes)]).toEqual(['VERSION_CONFLICT+ok']);
  });

  it('a custom role switched on again twice at the same moment is switched once', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const { id } = await custom();
      const off = await deactivateRole(await sa(), id);
      const [one, two] = [await sa(), await sa()];
      expect(
        await both(
          () => reactivateRole(one, id),
          () => reactivateRole(two, id),
        ),
      ).toBe('ok+ok');
      const after = await system((tx) => tx.role.findUniqueOrThrow({ where: { id } }));
      expect([after.active, after.version]).toEqual([true, off.version + 1]);
    }
  });

  it('the same "give role" request sent twice at the same moment makes one role, and both get it back', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const person = await createUser();
      const id = newId();
      const input = { roleId: role('EMP'), scopeType: 'UNIT' as const, scopeUnitId: unitA };
      const [one, two] = [await sa(), await sa()];
      expect(
        await both(
          () => grantRole(one, stale, person, id, input),
          () => grantRole(two, stale, person, id, input),
        ),
      ).toBe('ok+ok');
      expect(await system((tx) => tx.roleAssignment.count({ where: { userId: person } }))).toBe(1);
    }
  });

  it('a right taken back while "restore standard profile" runs is taken back once, and nothing given by hand is left', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const person = await employee();
      const given = await grantRight(await sa(), fresh(), person, newId(), {
        permissionKey: 'roster.view_draft',
        effect: 'GRANT',
        recordScope: 'ALL',
        scopeType: 'UNIT',
        scopeUnitId: unitA,
        validTo: dayFromToday(30),
        reason: 'Sweep',
      });
      const [one, two] = [await sa(), await sa()];
      const answers = await both(
        () => revokeRight(one, person, given.id, { reason: 'Sweep' }),
        () => restoreDefaultProfile(two, person, { reason: 'Sweep' }),
      );
      expect(answers).toBe('ok+ok');
      const open = await system((tx) => tx.permissionOverride.count({ where: { userId: person, revokedAt: null } }));
      expect(open).toBe(0);
    }
  });
});

describe('sweep: support access', () => {
  it('an access ended twice at the same moment ends once; the second is told it has ended', async () => {
    const outcomes: string[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const support = await createUser({ kind: 'SUPPORT' });
      const id = newId();
      await grantSupportAccess(await sa(), fresh(), id, {
        supportUserId: support,
        unitId: unitA,
        areas: ['roster-time'],
        endsAt: new Date(Date.now() + 2 * 3_600_000),
        reason: 'Sweep',
      });
      const [one, two] = [await sa(), await sa()];
      outcomes.push(
        await both(
          () => endSupportAccess(one, id),
          () => endSupportAccess(two, id),
        ),
      );
    }
    expect([...new Set(outcomes)]).toEqual(['INVALID_STATE+ok']);
  });
});
