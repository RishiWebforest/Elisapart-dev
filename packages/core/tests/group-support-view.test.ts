// Slice 1b-3: group structure (SA-22), support access (SA-25) and view as user (SA-14).
// Rules: docs/plans/foundation.md G-16, P-1…P-5, V-1…V-5; foundation-1b.md P-6, V-6, D-9…D-11.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  authenticateSession,
  authorize,
  buildAuthContext,
  can,
  changeHotelDirector,
  clearGrantCache,
  contextForSession,
  disconnectDb,
  endSupportAccess,
  endViewAs,
  expireSupportAccess,
  grantSupportAccess,
  groupStructure,
  listViewLog,
  newId,
  scopeOf,
  seenRights,
  SENSITIVE_AREA,
  sessionOverview,
  setGroupManager,
  signInWithPassword,
  signOut,
  startViewAs,
  supportAccess,
  supportAreas,
  timeoutViewAs,
  viewAsPage,
  withScope,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { permissionByKey } from '../src/platform/rights/catalogue';
import { assignRole, createUnit, createUser, createUserWithPassword, system } from './helpers';

let unitA: string;
let unitB: string;
let central: string;
let superAdmin: string;
let director: string;
let employee: string;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PASSWORD = 'correct horse battery';
const client = { ip: '203.0.113.60', userAgent: 'Mozilla/5.0 (Macintosh) Chrome/140.0' };
const ctx = (userId: string, now?: Date) => buildAuthContext(userId, now ? { now } : {});
const fresh = { stepUpAt: new Date() };
const stale = { stepUpAt: null };
const code = (error: unknown) => (error as { code?: string }).code;
const fails = async (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (e: unknown) => code(e),
  );
const holds = async (userId: string, key: string, unitId: string, now?: Date) => {
  const context = await ctx(userId, now);
  return withScope(scopeOf(context), (tx) => can(tx, context, key, { unitId, access: 'read' }));
};
const berlinDay = (date: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(date);

/** A right given directly, as the rights editor would. */
async function give(userId: string, key: string, unitId: string | null) {
  await system((tx) =>
    tx.permissionOverride.create({
      data: {
        id: newId(),
        userId,
        permissionKey: key,
        effect: 'GRANT',
        recordScope: 'ALL',
        scopeType: unitId ? 'UNIT' : 'GROUP_WIDE',
        scopeUnitId: unitId,
        reason: 'test',
        validTo: permissionByKey(key)?.sensitive ? new Date(Date.now() + 30 * DAY) : null,
        grantedById: superAdmin,
      },
    }),
  );
}

async function signedIn(role?: string, unit?: string) {
  const user = await createUserWithPassword(PASSWORD);
  if (role) await assignRole(user.id, role, role === 'SA' ? undefined : unit);
  const session = await signInWithPassword({ email: user.email, password: PASSWORD, client });
  return { ...user, token: session.sessionToken, state: await authenticateSession(session.sessionToken) };
}

beforeAll(async () => {
  unitA = await createUnit('KAA');
  unitB = await createUnit('KBB');
  central = (await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' } })))?.id ?? (await createUnit('KCE', 'CENTRAL'));
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitA);
  employee = await createUser();
  // Review 07 round: the dialogs' list of people stops at 500 by name (known issue of 2 Dec 2026); on the
  // shared test database a "Test User" can fall behind it. A name that sorts first keeps this test about the
  // rule, not about how many accounts other test files made.
  await system((tx) =>
    tx.user.update({ where: { id: employee }, data: { firstName: 'Aaron', lastName: 'Aalbers', displayName: 'Aaron Aalbers' } }),
  );
  // The director too (seen in the closing round of the review 10 fix round, 18 Dec 2026).
  await system((tx) =>
    tx.user.update({ where: { id: director }, data: { firstName: 'Aaron', lastName: 'Aaberg', displayName: 'Aaron Aaberg' } }),
  );
  await assignRole(employee, 'EMP', unitA);
  // Roster and time are live in both hotels, so a missing right is the only reason for a refusal.
  await system(async (tx) => {
    for (const unitId of [unitA, unitB]) {
      for (const module of ['roster', 'time'] as const) {
        const goLive = await tx.goLiveRecord.create({
          data: { id: newId(), unitId, module, approvedById: superAdmin, effectiveDate: new Date('2026-01-01'), releaseVersion: 'test' },
        });
        await tx.unitModule.create({ data: { id: newId(), unitId, module, stage: 'PRODUCTION', currentGoLiveId: goLive.id } });
      }
    }
  });
});

beforeEach(() => clearGrantCache());

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('group structure (SA-22)', () => {
  it('shows owners, group managers, the director of each hotel and who holds the central areas', async () => {
    const owner = await createUser({ kind: 'OWNER_INVESTOR' });
    await assignRole(owner, 'OWN', unitA);
    await give(owner, 'contracts.view', unitA);
    const sa = await ctx(superAdmin);
    const view = await groupStructure(sa);

    const ownerRow = view.owners.find((o) => o.user.id === owner);
    expect(ownerRow?.units.map((u) => u.id)).toEqual([unitA]);
    expect(ownerRow?.additionalRights).toBe(1);
    const hotelA = view.hotels.find((h) => h.unit.id === unitA);
    expect(hotelA?.directors.map((d) => [d.user.id, d.acting, d.state])).toEqual([[director, false, 'ACTIVE']]);
    expect(view.hotels.find((h) => h.unit.id === unitB)?.directors).toEqual([]);
    expect(view.hotels.some((h) => h.unit.id === central)).toBe(false);
    expect(view.central.map((p) => p.id)).toContain(superAdmin);
    expect(view.may).toEqual({ manage: true, crossProperty: true });
    // Staff only: an owner account is not offered as group manager or hotel director.
    expect(view.people.some((p) => p.id === owner)).toBe(false);
    expect(view.people.some((p) => p.id === employee)).toBe(true);
  });

  it('a hotel director without the right does not see it; one with the right sees their own hotel only', async () => {
    expect(await fails(groupStructure(await ctx(director)))).toBe('PERMISSION_DENIED');
    const local = await createUser();
    await assignRole(local, 'LA', unitB);
    await give(local, 'admin.users_view', unitB);
    const view = await groupStructure(await ctx(local));
    expect(view.hotels.map((h) => h.unit.id)).toEqual([unitB]);
    expect(view.central).toEqual([]);
    expect(view.may).toEqual({ manage: false, crossProperty: false });
  });

  it('a group manager gets selected hotels, then all current and future hotels', async () => {
    const manager = await createUser();
    const sa = await ctx(superAdmin);
    expect(await fails(setGroupManager(sa, fresh, manager, { allHotels: false, unitIds: [] }))).toBe('VALIDATION_ERROR');

    const first = await setGroupManager(sa, fresh, manager, { allHotels: false, unitIds: [unitA, unitB] });
    expect(first.started).toHaveLength(2);
    expect(await holds(manager, 'reports.standard_view', unitA)).toBe(true);
    let row = (await groupStructure(await ctx(superAdmin))).groupManagers.find((m) => m.user.id === manager);
    expect(row?.allHotels).toBe(false);
    expect(row?.units.map((u) => u.id).sort()).toEqual([unitA, unitB].sort());

    // The same again changes nothing.
    expect(await setGroupManager(await ctx(superAdmin), fresh, manager, { allHotels: false, unitIds: [unitA, unitB] })).toEqual({
      started: [],
      ended: 0,
    });

    // "All current and future hotels" needs a reason; Central stays a choice of its own.
    expect(await fails(setGroupManager(await ctx(superAdmin), fresh, manager, { allHotels: true, unitIds: [central] }))).toBe(
      'REASON_REQUIRED',
    );
    const all = await setGroupManager(await ctx(superAdmin), fresh, manager, {
      allHotels: true,
      unitIds: [unitA, central],
      reason: 'Leads the group',
    });
    expect(all.started.map((a) => a.scopeType).sort()).toEqual(['ALL_HOTELS', 'UNIT']);
    expect(all.ended).toBe(2);
    row = (await groupStructure(await ctx(superAdmin))).groupManagers.find((m) => m.user.id === manager);
    expect(row?.allHotels).toBe(true);
    expect(row?.units.map((u) => u.id)).toEqual([central]);

    // A hotel opened later is included without a new assignment.
    const later = await createUnit('KCC');
    clearGrantCache();
    expect(await holds(manager, 'reports.standard_view', later)).toBe(true);
  });

  it('someone who manages rights in one hotel cannot hand out the whole group', async () => {
    const local = await createUser();
    await assignRole(local, 'LA', unitA);
    await give(local, 'admin.users_view', unitA);
    await give(local, 'admin.rights_manage', unitA);
    const person = await createUser();
    await assignRole(person, 'EMP', unitA);
    // Without the right to manage the group structure nothing on this screen can be changed (G-23).
    const actor = await ctx(local);
    expect(await fails(setGroupManager(actor, fresh, person, { allHotels: true, unitIds: [], reason: 'x' }))).toBe('PERMISSION_DENIED');
    expect(await fails(setGroupManager(actor, fresh, person, { allHotels: false, unitIds: [unitA] }))).toBe('PERMISSION_DENIED');
    // With that right, but rights management in one hotel only: all hotels stays with Central, and nobody names themselves.
    await give(local, 'admin.group_hierarchy_manage', null);
    clearGrantCache();
    const withRight = await ctx(local);
    expect(await fails(setGroupManager(withRight, fresh, person, { allHotels: true, unitIds: [], reason: 'x' }))).toBe(
      'CROSS_PROPERTY_CENTRAL_ONLY',
    );
    expect(await fails(setGroupManager(withRight, fresh, local, { allHotels: false, unitIds: [unitA] }))).toBe('SELF_GRANT_NOT_ALLOWED');
  });

  it('changing the hotel director ends the old assignment and can mark the new one as acting', async () => {
    const hotel = await createUnit('KDD');
    const old = await createUser();
    await assignRole(old, 'LA', hotel);
    const next = await createUser();
    const sa = await ctx(superAdmin);

    const result = await changeHotelDirector(sa, fresh, hotel, { userId: next, acting: true });
    expect(result.ended).toBe(1);
    clearGrantCache();
    expect(await holds(old, 'roster.view_draft', hotel)).toBe(false);
    const directors = (await groupStructure(await ctx(superAdmin))).hotels.find((h) => h.unit.id === hotel)?.directors;
    expect(directors?.map((d) => [d.user.id, d.acting])).toEqual([[next, true]]);
    // The old assignment stays in the history.
    const history = await system((tx) => tx.roleAssignment.findMany({ where: { userId: old, scopeUnitId: hotel } }));
    expect(history).toHaveLength(1);
    expect(history[0]?.endedAt).not.toBeNull();

    expect(await fails(changeHotelDirector(await ctx(superAdmin), fresh, hotel, { userId: next, acting: true }))).toBe('INVALID_STATE');
    // No longer acting: a new assignment replaces the acting one.
    await changeHotelDirector(await ctx(superAdmin), fresh, hotel, { userId: next, acting: false });
    const after = (await groupStructure(await ctx(superAdmin))).hotels.find((h) => h.unit.id === hotel)?.directors;
    expect(after?.map((d) => [d.user.id, d.acting])).toEqual([[next, false]]);
  });

  it('a change from a later day keeps the old director until then', async () => {
    const hotel = await createUnit('KEE');
    const old = await createUser();
    await assignRole(old, 'LA', hotel);
    const next = await createUser();
    const inAWeek = new Date(Date.now() + 7 * DAY);
    await changeHotelDirector(await ctx(superAdmin), fresh, hotel, { userId: next, acting: false, effectiveFrom: berlinDay(inAWeek) });

    expect(await holds(old, 'hr.employee_view', hotel)).toBe(true);
    expect(await fails(ctx(next))).toBe('resolved');
    expect((await ctx(next)).grants.unitIds).toEqual([]);
    const later = new Date(inAWeek.getTime() + DAY);
    clearGrantCache();
    expect(await holds(old, 'hr.employee_view', hotel, later)).toBe(false);
    expect(await holds(next, 'hr.employee_view', hotel, later)).toBe(true);
    const directors = (await groupStructure(await ctx(superAdmin))).hotels.find((h) => h.unit.id === hotel)?.directors;
    expect(directors?.map((d) => [d.user.id, d.state]).sort()).toEqual(
      [
        [old, 'ACTIVE'],
        [next, 'FUTURE'],
      ].sort(),
    );
    expect(
      await fails(changeHotelDirector(await ctx(superAdmin), fresh, hotel, { userId: next, acting: false, effectiveFrom: '2020-01-01' })),
    ).toBe('VALIDATION_ERROR');
  });

  it('nobody names themselves; Central has no hotel director; another hotel is not found', async () => {
    const sa = await ctx(superAdmin);
    // A group-wide Super Admin may list themselves as acting director (the role gives them nothing new),
    // but not as the permanent one; nobody else may name themselves at all.
    expect(await fails(changeHotelDirector(sa, fresh, unitA, { userId: superAdmin, acting: false }))).toBe('SELF_GRANT_NOT_ALLOWED');
    const spare = await createUnit('KFF');
    clearGrantCache();
    const own = await changeHotelDirector(await ctx(superAdmin), fresh, spare, { userId: superAdmin, acting: true });
    expect(own.started.scopeUnitId).toBe(spare);
    const listed = (await groupStructure(await ctx(superAdmin))).hotels.find((h) => h.unit.id === spare)?.directors;
    expect(listed?.map((d) => [d.user.id, d.acting])).toEqual([[superAdmin, true]]);
    expect(await fails(changeHotelDirector(sa, fresh, central, { userId: employee, acting: false }))).toBe('NOT_AVAILABLE_FOR_UNIT_TYPE');
    const owner = await createUser({ kind: 'OWNER_INVESTOR' });
    expect(await fails(changeHotelDirector(sa, fresh, unitA, { userId: owner, acting: false }))).toBe('ROLE_NOT_ALLOWED_FOR_ACCOUNT');

    const local = await createUser();
    await assignRole(local, 'LA', unitA);
    await give(local, 'admin.users_view', unitA);
    await give(local, 'admin.rights_manage', unitA);
    expect(await fails(changeHotelDirector(await ctx(local), fresh, unitB, { userId: employee, acting: false }))).toBe('NOT_FOUND');
    // In their own hotel: not without the right to manage the group structure (G-23).
    expect(await fails(changeHotelDirector(await ctx(local), fresh, unitA, { userId: employee, acting: false }))).toBe('PERMISSION_DENIED');
    await give(local, 'admin.group_hierarchy_manage', null);
    clearGrantCache();
    expect(await fails(changeHotelDirector(await ctx(local), fresh, unitA, { userId: local, acting: true }))).toBe(
      'SELF_GRANT_NOT_ALLOWED',
    );
    // Handing over one's own directorship is allowed: the actor's assignment ends, the other person's starts.
    const handedOver = await changeHotelDirector(await ctx(local), fresh, unitA, { userId: employee, acting: false });
    expect(handedOver.ended).toBeGreaterThanOrEqual(2);
    clearGrantCache();
    expect(await holds(local, 'roster.view_draft', unitA)).toBe(false);
    expect(await holds(director, 'roster.view_draft', unitA)).toBe(false);
    expect(await holds(employee, 'roster.view_draft', unitA)).toBe(true);
  });
});

describe('support access (SA-25)', () => {
  const inHours = (hours: number, from = new Date()) => new Date(from.getTime() + hours * HOUR);
  const supportUser = () => createUser({ kind: 'SUPPORT' });

  it('offers one area per module row with read rights only, and HR and payroll data apart', () => {
    const areas = supportAreas();
    const roster = areas.find((a) => a.key === 'roster-time');
    expect(roster?.permissionKeys).toContain('roster.view_published');
    expect(roster?.permissionKeys).toContain('time.records_view');
    expect(roster?.permissionKeys).not.toContain('roster.publish');
    const ordinary = areas.filter((a) => a.key !== SENSITIVE_AREA);
    expect(ordinary.flatMap((a) => a.sensitiveKeys)).toEqual([]);
    expect(ordinary.flatMap((a) => a.permissionKeys).filter((key) => permissionByKey(key)?.sensitive)).toEqual([]);
    const personal = areas.find((a) => a.key === SENSITIVE_AREA);
    expect(personal?.sensitiveKeys).toContain('hr.salary_view');
    expect(personal?.sensitiveKeys).toContain('payroll.month_view');
    expect(personal?.sensitiveKeys.every((key) => permissionByKey(key)?.sensitive)).toBe(true);
  });

  it('gives the read rights of the ticked areas in one hotel, for the time of the grant only', async () => {
    const support = await supportUser();
    expect(await fails(ctx(support))).toBe('SUPPORT_ACCESS_INACTIVE');
    const id = newId();
    const sa = await ctx(superAdmin);
    const grant = await grantSupportAccess(sa, fresh, id, {
      supportUserId: support,
      unitId: unitA,
      areas: ['roster-time'],
      endsAt: inHours(2),
      reason: 'Check the week copy error',
    });
    expect(grant.state).toBe('ACTIVE');
    expect(grant.areas).toEqual(['roster-time']);
    expect(grant.unit?.id).toBe(unitA);

    const context = await ctx(support);
    expect(context.supportAccessGrantId).toBe(id);
    expect(context.grants.unitIds).toEqual([unitA]);
    expect(await holds(support, 'roster.view_published', unitA)).toBe(true);
    expect(await holds(support, 'admin.settings_view', unitA)).toBe(true);
    // Reading only, nothing about people, nothing in another hotel.
    expect(await holds(support, 'roster.publish', unitA)).toBe(false);
    expect(await holds(support, 'hr.employee_view', unitA)).toBe(false);
    expect(await holds(support, 'hr.salary_view', unitA)).toBe(false);
    expect(context.grants.units.has(unitB)).toBe(false);
    // After the end the account cannot act any more.
    clearGrantCache();
    expect(await fails(ctx(support, inHours(3)))).toBe('SUPPORT_ACCESS_INACTIVE');

    // The same request again returns the grant and adds nothing.
    const again = await grantSupportAccess(await ctx(superAdmin), fresh, id, {
      supportUserId: support,
      unitId: unitA,
      areas: ['roster-time'],
      endsAt: inHours(2),
      reason: 'Check the week copy error',
    });
    expect(again.id).toBe(id);
    expect(await system((tx) => tx.roleAssignment.count({ where: { userId: support } }))).toBe(1);
    const view = await supportAccess(await ctx(superAdmin));
    expect(view.grants.find((g) => g.id === id)?.supportUser.id).toBe(support);
    expect(view.accounts.some((a) => a.id === support)).toBe(true);
    expect(view.maxHours).toBe(72);
  });

  it('refuses what the rules do not allow', async () => {
    const support = await supportUser();
    const sa = await ctx(superAdmin);
    const base = { supportUserId: support, unitId: unitA, areas: ['roster-time'], endsAt: inHours(2), reason: 'Check' };
    expect(await fails(grantSupportAccess(sa, fresh, newId(), { ...base, endsAt: inHours(73) }))).toBe('SUPPORT_DURATION_TOO_LONG');
    expect(await fails(grantSupportAccess(sa, fresh, newId(), { ...base, reason: '  ' }))).toBe('REASON_REQUIRED');
    expect(await fails(grantSupportAccess(sa, fresh, newId(), { ...base, areas: [] }))).toBe('VALIDATION_ERROR');
    expect(await fails(grantSupportAccess(sa, fresh, newId(), { ...base, areas: ['nonsense'] }))).toBe('VALIDATION_ERROR');
    expect(await fails(grantSupportAccess(sa, fresh, newId(), { ...base, endsAt: new Date(Date.now() - HOUR) }))).toBe('VALIDATION_ERROR');
    expect(await fails(grantSupportAccess(sa, fresh, newId(), { ...base, supportUserId: employee }))).toBe('ROLE_NOT_ALLOWED_FOR_ACCOUNT');
    expect(await fails(grantSupportAccess(sa, stale, newId(), base))).toBe('STEP_UP_REQUIRED');
    expect(await fails(grantSupportAccess(await ctx(director), fresh, newId(), base))).toBe('PERMISSION_DENIED');
    expect(await fails(supportAccess(await ctx(director)))).toBe('PERMISSION_DENIED');
    // A sensitive right outside a ticked area.
    expect(await fails(grantSupportAccess(sa, fresh, newId(), { ...base, includedSensitiveKeys: ['hr.salary_view'] }))).toBe(
      'VALIDATION_ERROR',
    );
    expect(await system((tx) => tx.supportAccessGrant.count({ where: { supportUserId: support } }))).toBe(0);
  });

  it('HR and payroll data need each sensitive right named and confirmed a second time', async () => {
    const support = await supportUser();
    const sa = await ctx(superAdmin);
    const base = {
      supportUserId: support,
      unitId: unitA,
      areas: [SENSITIVE_AREA],
      includedSensitiveKeys: ['hr.salary_view', 'payroll.month_view'],
      endsAt: inHours(4),
      reason: 'Payroll export differs',
    };
    const refused = await grantSupportAccess(sa, fresh, newId(), { ...base, confirmations: ['hr.salary_view'] }).catch((e: unknown) => e);
    expect(code(refused)).toBe('SECOND_CONFIRMATION_REQUIRED');
    expect((refused as { details: { code: string }[] }).details.map((d) => d.code)).toEqual(['payroll.month_view']);

    const grant = await grantSupportAccess(sa, fresh, newId(), { ...base, confirmations: base.includedSensitiveKeys });
    expect(grant.areas).toContain(SENSITIVE_AREA);
    expect(grant.sensitiveKeys).toEqual(base.includedSensitiveKeys);
    expect(await holds(support, 'hr.employee_view', unitA)).toBe(true);
    expect(await holds(support, 'hr.salary_view', unitA)).toBe(true);
    // A sensitive right that was not named stays out.
    expect(await holds(support, 'hr.bank_view', unitA)).toBe(false);
  });

  it('ending it signs the support account out at once', async () => {
    const support = await createUserWithPassword(PASSWORD, { kind: 'SUPPORT' });
    const blocked = await signInWithPassword({ email: support.email, password: PASSWORD, client }).catch((e: unknown) => e);
    expect(code(blocked)).toBe('SUPPORT_ACCESS_INACTIVE');
    const id = newId();
    await grantSupportAccess(await ctx(superAdmin), fresh, id, {
      supportUserId: support.id,
      unitId: unitA,
      areas: ['roster-time'],
      endsAt: inHours(2),
      reason: 'Check',
    });
    clearGrantCache();
    const session = await signInWithPassword({ email: support.email, password: PASSWORD, client });
    expect((await authenticateSession(session.sessionToken)).userId).toBe(support.id);

    const ended = await endSupportAccess(await ctx(superAdmin), id, client);
    expect(ended.state).toBe('ENDED');
    await expect(authenticateSession(session.sessionToken)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    clearGrantCache();
    expect(await fails(ctx(support.id))).toBe('SUPPORT_ACCESS_INACTIVE');
    expect(await fails(endSupportAccess(await ctx(superAdmin), id))).toBe('INVALID_STATE');
    expect(await fails(endSupportAccess(await ctx(superAdmin), newId()))).toBe('NOT_FOUND');
    const events = await system((tx) => tx.securityEvent.findMany({ where: { userId: support.id }, select: { type: true } }));
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['SUPPORT_ACCESS_STARTED', 'SUPPORT_ACCESS_ENDED']));
  });

  it('the expiry job closes an access whose time is over and ends its sessions', async () => {
    const support = await createUserWithPassword(PASSWORD, { kind: 'SUPPORT' });
    const id = newId();
    const endsAt = inHours(1);
    await grantSupportAccess(await ctx(superAdmin), fresh, id, {
      supportUserId: support.id,
      unitId: unitA,
      areas: ['roster-time'],
      endsAt,
      reason: 'Check',
    });
    clearGrantCache();
    const session = await signInWithPassword({ email: support.email, password: PASSWORD, client });

    expect((await expireSupportAccess(new Date())).expired).toBe(0);
    expect((await authenticateSession(session.sessionToken)).userId).toBe(support.id);
    expect((await expireSupportAccess(new Date(endsAt.getTime() + 30_000))).expired).toBe(1);
    await expect(authenticateSession(session.sessionToken)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    const row = await system((tx) => tx.supportAccessGrant.findUniqueOrThrow({ where: { id } }));
    expect(row.endedAt?.toISOString()).toBe(endsAt.toISOString());
    expect(row.endedById).toBeNull();
    // Running it again finds nothing.
    expect((await expireSupportAccess(new Date(endsAt.getTime() + 60_000))).expired).toBe(0);
    const view = await supportAccess(await ctx(superAdmin, new Date(endsAt.getTime() + 60_000)));
    expect(view.grants.find((g) => g.id === id)?.state).toBe('EXPIRED');
  });
});

describe('view as user (SA-14)', () => {
  it('starts with a reason and a fresh identity check, and is logged', async () => {
    const admin = await signedIn('SA');
    const own = await contextForSession(admin.state);
    expect(await fails(startViewAs(own, admin.state, { targetUserId: employee, reason: ' ' }))).toBe('REASON_REQUIRED');
    expect(await fails(startViewAs(own, { ...admin.state, stepUpAt: null }, { targetUserId: employee, reason: 'Question' }))).toBe(
      'STEP_UP_REQUIRED',
    );
    const view = await startViewAs(own, admin.state, { targetUserId: employee, reason: 'Question about the day account' }, client);
    expect(view.target.id).toBe(employee);
    expect(view.endedAt).toBeNull();

    const state = await authenticateSession(admin.token);
    expect(state.viewAsSessionId).toBe(view.id);
    const events = await system((tx) => tx.securityEvent.findMany({ where: { userId: admin.id, type: 'VIEW_AS_STARTED' } }));
    expect(events).toHaveLength(1);
    expect(events[0]?.detail).toMatchObject({ targetUserId: employee, viewAsSessionId: view.id });
    const reads = await system((tx) => tx.sensitiveAccess.findMany({ where: { viewAsSessionId: view.id } }));
    expect(reads.map((r) => [r.accessType, r.userId, r.entityId])).toEqual([['VIEW_AS_START', admin.id, employee]]);

    // One view per admin.
    expect(await fails(startViewAs(await contextForSession(state, { own: true }), state, { targetUserId: director, reason: 'x' }))).toBe(
      'VIEW_AS_ALREADY_ACTIVE',
    );
    await endViewAs(state, client);
  });

  it('shows what the person sees, limited to what the admin may see too, and changes nothing', async () => {
    const admin = await signedIn('SA');
    // The person holds a right for all records that a Super Admin holds too.
    const target = await createUser();
    await assignRole(target, 'EMP', unitA);
    await give(target, 'admin.settings_view', unitA);
    await startViewAs(await contextForSession(admin.state), admin.state, { targetUserId: target, reason: 'Check the menu' });
    const state = await authenticateSession(admin.token);

    const context = await contextForSession(state);
    expect(context.principal.userId).toBe(target);
    expect(context.viewAs?.adminUserId).toBe(admin.id);
    expect(context.grants.unitIds).toEqual([unitA]);
    expect(context.grants.groupLevel).toBe(false);
    await withScope(scopeOf(context), async (tx) => {
      expect(await can(tx, context, 'admin.settings_view', { unitId: unitA, access: 'read' })).toBe(true);
      // Not the admin's own rights, not another hotel.
      expect(await can(tx, context, 'admin.users_view', { unitId: unitA, access: 'read' })).toBe(false);
      expect(await can(tx, context, 'admin.settings_view', { unitId: unitB, access: 'read' })).toBe(false);
      await expect(authorize(tx, context, 'admin.settings_view', { unitId: unitA, access: 'write' })).rejects.toMatchObject({
        code: 'VIEW_AS_READ_ONLY',
      });
    });
    // A right the admin holds for all records and the person for their own counts with the person's reach.
    expect(context.grants.units.get(unitA)?.get('hr.employee_view')?.scopes).toEqual(['OWN']);
    await withScope(scopeOf(context), async (tx) => {
      // For showing buttons, the check answers for the viewed person; the change itself stays refused.
      expect(await can(tx, context, 'hr.profile_edit_own', { unitId: unitA, access: 'write' })).toBe(true);
      expect(await can(tx, context, 'admin.users_manage', { unitId: unitA, access: 'write' })).toBe(false);
      await expect(authorize(tx, context, 'hr.profile_edit_own', { unitId: unitA, access: 'write' })).rejects.toMatchObject({
        code: 'VIEW_AS_READ_ONLY',
      });
    });
    const seen = seenRights(context);
    expect(seen.map((s) => s.unitId)).toEqual([unitA]);
    expect(seen[0]?.rows.find((row) => row.rowKey === 'admin')?.read).toBe('PARTIAL');
    expect(seen[0]?.rows.find((row) => row.rowKey === 'hr')?.read).toBe('OWN');

    // The shell gets the person's hotels and rights, and knows that a view runs.
    const overview = await sessionOverview(state);
    expect(overview.viewAs?.targetName).toMatch(/^Test User/);
    expect(overview.user.id).toBe(admin.id);
    expect(overview.units?.map((u) => u.id)).toEqual([unitA]);
    expect(overview.permissions?.[unitA]).toContain('admin.settings_view');
    expect(overview.permissions?.group).toEqual([]);
    // The admin's own context is still there for ending the view.
    expect((await contextForSession(state, { own: true })).principal.userId).toBe(admin.id);

    const ended = await endViewAs(state, client);
    expect(ended.endReason).toBe('ENDED_BY_ADMIN');
    const after = await authenticateSession(admin.token);
    expect(after.viewAsSessionId).toBeNull();
    expect((await contextForSession(after)).principal.userId).toBe(admin.id);
    expect(await fails(endViewAs(after))).toBe('NOT_FOUND');
    const types = (await system((tx) => tx.sensitiveAccess.findMany({ where: { viewAsSessionId: ended.id }, orderBy: { id: 'asc' } }))).map(
      (r) => r.accessType,
    );
    expect(types).toEqual(['VIEW_AS_START', 'VIEW_AS_END']);
  });

  it('only active staff accounts can be viewed, and only by someone with the right', async () => {
    const admin = await signedIn('SA');
    const otherAdmin = await createUser();
    await assignRole(otherAdmin, 'SA');
    const office = await createUser({ kind: 'PAYROLL_OFFICE' });
    const gone = await createUser();
    await system((tx) => tx.user.update({ where: { id: gone }, data: { status: 'DEACTIVATED', deactivatedAt: new Date() } }));
    const own = await contextForSession(admin.state);
    for (const targetUserId of [admin.id, otherAdmin, office, gone]) {
      expect(await fails(startViewAs(own, admin.state, { targetUserId, reason: 'x' }))).toBe('VIEW_AS_TARGET_NOT_ALLOWED');
    }
    expect(await fails(startViewAs(own, admin.state, { targetUserId: newId(), reason: 'x' }))).toBe('NOT_FOUND');
    expect(await fails(startViewAs(own, admin.state, { targetUserId: employee, reason: 'x', unitId: unitB }))).toBe('VALIDATION_ERROR');

    const page = await viewAsPage(own);
    const ids = page.targets.map((t) => t.id);
    expect(ids).toContain(employee);
    expect(ids).toContain(director);
    for (const id of [admin.id, otherAdmin, office, gone]) expect(ids).not.toContain(id);
    expect(page.maxMinutes).toBe(60);

    const local = await signedIn('LA', unitA);
    const localCtx = await contextForSession(local.state);
    expect(await fails(startViewAs(localCtx, local.state, { targetUserId: employee, reason: 'x' }))).toBe('PERMISSION_DENIED');
    expect(await fails(viewAsPage(localCtx))).toBe('PERMISSION_DENIED');
    expect(await fails(listViewLog(localCtx))).toBe('PERMISSION_DENIED');
  });

  it('ends by itself after the longest duration, and with the sign-in session', async () => {
    const admin = await signedIn('SA');
    const started = new Date();
    const view = await startViewAs(await contextForSession(admin.state, { now: started }), admin.state, {
      targetUserId: employee,
      reason: 'Timeout',
    });
    await timeoutViewAs(new Date(started.getTime() + 59 * 60_000));
    expect((await authenticateSession(admin.token)).viewAsSessionId).toBe(view.id);
    expect((await timeoutViewAs(new Date(started.getTime() + 61 * 60_000))).ended).toBeGreaterThanOrEqual(1);
    expect((await authenticateSession(admin.token)).viewAsSessionId).toBeNull();
    const log = await listViewLog(await contextForSession(admin.state, { own: true }));
    expect(log.log.find((entry) => entry.id === view.id)?.endReason).toBe('TIMEOUT');
    // Newest first.
    expect([...log.log.map((entry) => entry.id)].sort().reverse()).toEqual(log.log.map((entry) => entry.id));

    const second = await startViewAs(await contextForSession(admin.state, { own: true }), admin.state, {
      targetUserId: employee,
      reason: 'Sign-out',
    });
    await signOut(admin.token, client);
    const row = await system((tx) => tx.viewAsSession.findUniqueOrThrow({ where: { id: second.id } }));
    expect(row.endReason).toBe('SESSION_ENDED');
  });

  it('a view of someone who was deactivated meanwhile ends on the next request', async () => {
    const admin = await signedIn('SA');
    const target = await createUser();
    await assignRole(target, 'EMP', unitA);
    const view = await startViewAs(await contextForSession(admin.state), admin.state, { targetUserId: target, reason: 'Check' });
    await system((tx) => tx.user.update({ where: { id: target }, data: { status: 'DEACTIVATED', deactivatedAt: new Date() } }));
    const state = await authenticateSession(admin.token);
    expect((await contextForSession(state)).principal.userId).toBe(admin.id);
    expect((await system((tx) => tx.viewAsSession.findUniqueOrThrow({ where: { id: view.id } }))).endedAt).not.toBeNull();
  });
});
