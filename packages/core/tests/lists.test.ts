// Slice 2a part 2 against the database: the account list sorts and keeps to its pages (LS-1, LS-2),
// and the lists that grow without end go on from a marker without a gap or a repeat (LS-3).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAuthContext, disconnectDb, newId } from '../src';
import { listAccounts } from '../src/modules/access/accounts.service';
import { supportAccess, supportHistory } from '../src/modules/access/support.service';
import { listSecurityEvents, userSessions } from '../src/modules/auth/admin-sessions.service';
import { listViewLog, viewAsPage } from '../src/modules/auth/view-as.service';
import { stopSenderBoss } from '../src/platform/jobs';
import { signInWithPassword } from '../src/modules/auth/password.service';
import { assignRole, createUnit, createUser, createUserWithPassword, system } from './helpers';

const PASSWORD = 'a long test password 1';

let unit: string;
let admin: string;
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
  });
});

describe('lists: "more" on the lists that grow without end', () => {
  it('the history of support access comes in parts of 20, newest start first, each access once', async () => {
    const support = await createUser({ kind: 'SUPPORT' });
    const role = await system((tx) => tx.role.findFirstOrThrow({ where: { key: 'SUP' }, select: { id: true } }));
    const mine: string[] = [];
    const base = Date.parse('2031-05-01T08:00:00Z');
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
    // Starts in 2031: these are the newest of the history, whatever other files left behind.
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
    const page = await viewAsPage(await sa());
    expect(page.log).toHaveLength(20);
    expect(page.log.map((entry) => entry.id)).toEqual([...mine].reverse().slice(0, 20));
    const next = await listViewLog(await sa(), { cursor: page.nextCursor as string });
    expect(next.log.slice(0, 3).map((entry) => entry.id)).toEqual([...mine].reverse().slice(20));
  });
});
