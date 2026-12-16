// Slice 2a part 2 against the database: the account list sorts and keeps to its pages (LS-1, LS-2),
// and the lists that grow without end go on from a marker without a gap or a repeat (LS-3).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAuthContext, disconnectDb, newId } from '../src';
import { listAccounts } from '../src/modules/access/accounts.service';
import { supportAccess, supportHistory } from '../src/modules/access/support.service';
import { createDepartment, setUnitDepartment } from '../src/modules/hr/departments.service';
import { createEmployee, linkAccount, listLinkableAccounts } from '../src/modules/hr/employees.service';
import { listAssignees } from '../src/modules/tasks/tasks.service';
import { listSecurityEvents, userSessions } from '../src/modules/auth/admin-sessions.service';
import { listViewLog, viewAsPage } from '../src/modules/auth/view-as.service';
import { stopSenderBoss } from '../src/platform/jobs';
import { clearGrantCache } from '../src/platform/rights/engine/context';
import { ownerPool, ownerQuery } from '../src/testing';
import { signInWithPassword } from '../src/modules/auth/password.service';
import { assignRole, createUnit, createUser, createUserWithPassword, functionValue, system } from './helpers';

const PASSWORD = 'a long test password 1';

let unit: string;
let admin: string;

/** A statement as the owner in system scope: removing what a test put into a log others read. */
async function asOwner(sql: string, params: unknown[]): Promise<void> {
  const pool = ownerPool();
  try {
    await ownerQuery(pool, sql, params);
  } finally {
    await pool.end();
  }
}

const sa = () => buildAuthContext(admin);

beforeAll(async () => {
  unit = await createUnit('XLA');
  admin = await createUser();
  await assignRole(admin, 'SA');
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('lists: the account list', () => {
  it('sorts by name, status and last sign-in, both ways; people who never signed in come last either way', async () => {
    const tag = `Sortier${Date.now().toString(36)}`;
    const people: [string, Date | null][] = [
      ['Berta', new Date('2026-11-01T08:00:00Z')],
      ['Anton', null],
      ['Cäsar', new Date('2026-11-20T08:00:00Z')],
    ];
    for (const [firstName, lastLoginAt] of people) {
      const id = await createUser();
      await assignRole(id, 'EMP', unit);
      await system((tx) =>
        tx.user.update({ where: { id }, data: { firstName, lastName: tag, displayName: `${firstName} ${tag}`, lastLoginAt } }),
      );
    }
    const names = async (sort?: string) =>
      (await listAccounts(await sa(), { q: tag, sort })).accounts.map((a) => a.displayName.split(' ')[0]);
    expect(await names()).toEqual(['Anton', 'Berta', 'Cäsar']);
    expect(await names('-name')).toEqual(['Cäsar', 'Berta', 'Anton']);
    expect(await names('lastSignIn')).toEqual(['Berta', 'Cäsar', 'Anton']);
    expect(await names('-lastSignIn')).toEqual(['Cäsar', 'Berta', 'Anton']);
    expect((await listAccounts(await sa(), { q: tag, sort: '-status' })).sort).toBe('-status');
    await expect(listAccounts(await sa(), { sort: 'email' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 400 });
  });

  it('a page beyond the last is the last page; an id that is not one as a filter finds nobody; % is a plain character', async () => {
    const all = await listAccounts(await sa(), { limit: 1 });
    const beyond = await listAccounts(await sa(), { limit: 1, page: 1e20 });
    expect(beyond.pagination.page).toBe(all.pagination.total);
    expect(beyond.accounts).toHaveLength(1);
    expect((await listAccounts(await sa(), { roleId: 'a'.repeat(36) })).accounts).toEqual([]);
    expect((await listAccounts(await sa(), { unitId: '-'.repeat(36) })).accounts).toEqual([]);
    expect((await listAccounts(await sa(), { q: '%' })).pagination.total).toBe(0);
    // A name that really contains the sign: found by it, and the sign does not stand for "anything" (it would
    // then also find the second name).
    const tag = `Rab${Date.now().toString(36)}`;
    const rename = async (name: string) => {
      const id = await createUser();
      await system((tx) => tx.user.update({ where: { id }, data: { firstName: 'Konto', lastName: name, displayName: `Konto ${name}` } }));
      return id;
    };
    const withSign = await rename(`Rabatt 50% ${tag}`);
    await rename(`Rabatt 500 ${tag}`);
    expect((await listAccounts(await sa(), { q: `50% ${tag}` })).accounts.map((account) => account.id)).toEqual([withSign]);
    expect((await listAccounts(await sa(), { q: `Rabatt 50_ ${tag}` })).accounts).toEqual([]);
    expect((await listAccounts(await sa(), { q: tag })).pagination.total).toBe(2);
  });
});

describe('lists: "more" on the lists that grow without end', () => {
  it('the history of support access comes in parts of 20, newest start first, each access once', async () => {
    const support = await createUser({ kind: 'SUPPORT' });
    const role = await system((tx) => tx.role.findFirstOrThrow({ where: { key: 'SUP' }, select: { id: true } }));
    const mine: string[] = [];
    // Review 09 fixes, part 5 (F-13): five years after the real today (on the hour), not a fixed day in 2031 that other
    // files' real-time accesses would one day pass.
    const base = Math.floor((Date.now() + 5 * 365 * 86_400_000) / 3_600_000) * 3_600_000;
    await system(async (tx) => {
      for (let n = 0; n < 45; n += 1) {
        const id = newId();
        mine.push(id);
        // Pairs with the same start, so the marker has to tell rows of one moment apart.
        const startsAt = new Date(base + Math.floor(n / 2) * 3_600_000);
        await tx.supportAccessGrant.create({
          data: {
            id,
            supportUserId: support,
            grantedById: admin,
            reason: `Test ${n}`,
            scopeType: 'UNIT',
            scopeUnitId: unit,
            roleId: role.id,
            startsAt,
            endsAt: new Date(startsAt.getTime() + 3_600_000),
            endedAt: new Date(startsAt.getTime() + 1_800_000),
            endedById: admin,
          },
        });
      }
    });
    try {
      // Starts five years ahead: these are the newest of the history, whatever other files left behind.
      const first = await supportAccess(await sa());
      const past = first.grants.filter((g) => g.state === 'ENDED' || g.state === 'EXPIRED');
      expect(past).toHaveLength(20);
      expect(first.nextCursor).not.toBeNull();
      const seen = past.map((g) => g.id);
      let cursor = first.nextCursor;
      for (let rounds = 0; cursor && rounds < 3; rounds += 1) {
        const next = await supportHistory(await sa(), { cursor });
        seen.push(...next.grants.map((g) => g.id));
        cursor = next.nextCursor;
      }
      const found = seen.filter((id) => mine.includes(id));
      expect(found).toHaveLength(45);
      expect(new Set(found).size).toBe(45);
      // Newest start first: the last one made (the latest start) leads.
      expect(seen.slice(0, 2).sort()).toEqual(mine.slice(-1).concat(mine.slice(-2, -1)).sort());
      await expect(supportHistory(await sa(), { cursor: 'not-a-marker' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      // Someone without the right gets nothing of it.
      const employee = await createUser();
      await assignRole(employee, 'EMP', unit);
      await expect(supportHistory(await buildAuthContext(employee))).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    } finally {
      // Other files look at the newest part of the history: nothing of this test stays in it.
      await asOwner(`DELETE FROM support_access_grants WHERE id = ANY($1::uuid[])`, [mine]);
    }
  });

  it("an account's security log shows the newest 50 events and goes on from there", async () => {
    const person = await createUser();
    await assignRole(person, 'EMP', unit);
    const base = Date.parse('2026-11-01T08:00:00Z');
    await system((tx) =>
      tx.securityEvent.createMany({
        data: Array.from({ length: 57 }, (_, n) => ({
          id: newId(),
          userId: person,
          type: 'LOGIN_SUCCEEDED' as const,
          occurredAt: new Date(base + Math.floor(n / 3) * 60_000),
        })),
      }),
    );
    const view = await userSessions(await sa(), person);
    expect(view.events).toHaveLength(50);
    expect(view.eventsNextCursor).not.toBeNull();
    const rest = await listSecurityEvents(await sa(), { userId: person, cursor: view.eventsNextCursor as string });
    expect(rest.events).toHaveLength(7);
    expect(rest.nextCursor).toBeNull();
    const ids = [...view.events, ...rest.events].map((event) => event.id as string);
    expect(new Set(ids).size).toBe(57);
    // An account with few events has nothing to load.
    const quiet = await createUser();
    await assignRole(quiet, 'EMP', unit);
    expect((await userSessions(await sa(), quiet)).eventsNextCursor).toBeNull();
  });

  it('the log of views shows 20 entries and goes on from its marker', async () => {
    const target = await createUser();
    await assignRole(target, 'EMP', unit);
    // A view belongs to the admin's own session.
    const signedIn = await createUserWithPassword(PASSWORD);
    const { sessionId } = await signInWithPassword({
      email: signedIn.email,
      password: PASSWORD,
      client: { ip: '127.0.0.1', userAgent: 'vitest' },
    });
    const session = { id: sessionId };
    const mine: string[] = [];
    await system(async (tx) => {
      for (let n = 0; n < 23; n += 1) {
        const id = newId();
        mine.push(id);
        await tx.viewAsSession.create({
          data: {
            id,
            adminUserId: admin,
            targetUserId: target,
            sessionId: session.id,
            reason: `Test ${n}`,
            endedAt: new Date(),
            endReason: 'ENDED_BY_ADMIN',
          },
        });
      }
    });
    try {
      const page = await viewAsPage(await sa());
      expect(page.log).toHaveLength(20);
      expect(page.log.map((entry) => entry.id)).toEqual([...mine].reverse().slice(0, 20));
      const next = await listViewLog(await sa(), { cursor: page.nextCursor as string });
      expect(next.log.slice(0, 3).map((entry) => entry.id)).toEqual([...mine].reverse().slice(20));
    } finally {
      // Other files look at the newest entries of the log.
      await asOwner(`DELETE FROM view_as_sessions WHERE id = ANY($1::uuid[])`, [mine]);
    }
  });
});

describe('lists to pick from (rule PK-1): searched and handed out in parts, each with its own rule', () => {
  const named = async (name: string, role: string | null, inUnit: string | null) => {
    const id = await createUser();
    const [firstName, ...rest] = name.split(' ');
    await system((tx) => tx.user.update({ where: { id }, data: { firstName, lastName: rest.join(' '), displayName: name } }));
    if (role) await assignRole(id, role, inUnit ?? undefined);
    return id;
  };

  it('the people a task can be given to: every one once, K-2 still decides, nobody of another hotel', async () => {
    const hotel = await createUnit('XLB');
    const other = await createUnit('XLC');
    const tag = `Wahl${Date.now().toString(36)}`;
    const director = await named(`${tag} Leitung`, 'LA', hotel);
    const staff: string[] = [];
    for (let n = 1; n <= 23; n += 1) staff.push(await named(`${tag} Person ${String(n).padStart(2, '0')}`, 'EMP', hotel));
    // A department head without the employee profile cannot work tasks yet (K-2); a person of another hotel is not here.
    const headOnly = await named(`${tag} Nur Abteilungsleitung`, 'DH', hotel);
    const elsewhere = await named(`${tag} Anderes Hotel`, 'EMP', other);
    const ctx = () => buildAuthContext(director);

    const seen: string[] = [];
    let cursor: string | null = null;
    let parts = 0;
    do {
      const page = await listAssignees(await ctx(), hotel, { q: tag, limit: 10, cursor });
      expect(page.items.length).toBeLessThanOrEqual(10);
      seen.push(...page.items.map((person) => person.userId));
      cursor = page.nextCursor;
      parts += 1;
    } while (cursor && parts < 10);
    expect(parts).toBeGreaterThanOrEqual(3);
    expect(new Set(seen).size).toBe(seen.length);
    expect([...seen].sort()).toEqual([director, ...staff].sort());
    expect(seen).not.toContain(headOnly);
    expect(seen).not.toContain(elsewhere);
    // In the order of the names, whatever the part.
    const first = await listAssignees(await ctx(), hotel, { q: tag, limit: 3 });
    expect(first.items.map((person) => person.displayName)).toEqual([`${tag} Leitung`, `${tag} Person 01`, `${tag} Person 02`]);
    // The search is by name, with its signs as plain characters; a made-up marker is refused.
    expect((await listAssignees(await ctx(), hotel, { q: `${tag} person 2` })).items.map((p) => p.displayName)).toEqual([
      `${tag} Person 20`,
      `${tag} Person 21`,
      `${tag} Person 22`,
      `${tag} Person 23`,
    ]);
    expect((await listAssignees(await ctx(), hotel, { q: '%' })).items).toEqual([]);
    // A name with the sign in it: found by it; the sign is not "anything".
    const withSign = await named(`${tag} Rabatt 50% Kasse`, 'EMP', hotel);
    await named(`${tag} Rabatt 500 Kasse`, 'EMP', hotel);
    expect((await listAssignees(await ctx(), hotel, { q: '50% Kasse' })).items.map((p) => p.userId)).toEqual([withSign]);
    expect((await listAssignees(await ctx(), hotel, { q: 'Rabatt 50_ Kasse' })).items).toEqual([]);
    await expect(listAssignees(await ctx(), hotel, { cursor: 'not-a-marker' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 400,
    });
    await expect(listAssignees(await ctx(), other)).rejects.toMatchObject({ code: 'UNIT_OUT_OF_SCOPE' });
  });

  it('the accounts an employee can be linked to: free internal accounts, found by name or address, in parts', async () => {
    const hotel = await createUnit('XLD');
    // The admin's rights were read before this hotel existed.
    clearGrantCache();
    const tag = `Konto${Date.now().toString(36)}`;
    const department = await createDepartment(await sa(), newId(), {
      code: `XL${Date.now().toString(36).slice(-4).toUpperCase()}`,
      name: `Abteilung ${tag}`,
    });
    const inHotel = (await setUnitDepartment(await sa(), hotel, department.id, true)).inUnit?.unitDepartmentId as string;
    const employee = await createEmployee(await sa(), newId(), {
      employeeNumber: `XL${Date.now().toString(36)}`,
      firstName: 'Lena',
      lastName: 'Ohne Konto',
      email: `lena-${newId()}@example.test`,
      phone: '+49 331 555 5050',
      entryDate: '2025-01-01',
      unitId: hotel,
      unitDepartmentId: inHotel,
      functionValueId: await functionValue('Rezeption'),
    });
    const free: string[] = [];
    for (let n = 1; n <= 12; n += 1) free.push(await named(`${tag} Frei ${String(n).padStart(2, '0')}`, 'EMP', hotel));
    const first = await listLinkableAccounts(await sa(), employee.id, { q: tag, limit: 5 });
    expect(first.items.map((account) => account.displayName)).toEqual([1, 2, 3, 4, 5].map((n) => `${tag} Frei 0${n}`));
    const seen = [...first.items];
    let cursor = first.nextCursor;
    while (cursor) {
      const page = await listLinkableAccounts(await sa(), employee.id, { q: tag, limit: 5, cursor });
      seen.push(...page.items);
      cursor = page.nextCursor;
    }
    expect(seen.map((account) => account.userId)).toEqual(free);
    // Found by the address too; a linked account is no longer offered.
    const one = seen[3] as { userId: string; email: string };
    expect((await listLinkableAccounts(await sa(), employee.id, { q: one.email })).items.map((account) => account.userId)).toEqual([
      one.userId,
    ]);
    await linkAccount(await sa(), employee.id, { version: employee.version, userId: one.userId });
    expect((await listLinkableAccounts(await sa(), employee.id, { q: one.email })).items).toEqual([]);
  });
});
