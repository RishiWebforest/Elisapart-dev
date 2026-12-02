// The own security page and session administration (foundation plan A-17, A-19, S-1…S-5; COM-04, SA-07).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAuthContext, disconnectDb, newId } from '../src';
import {
  accountSecurity,
  changePassword,
  cleanupAuth,
  endOtherSessions,
  endOwnSession,
  removeOwnDevice,
  removePasskey,
  renamePasskey,
  updatePreferences,
} from '../src/modules/auth/account.service';
import {
  adminEndAllSessions,
  adminEndSession,
  adminRevokeDevice,
  listSecurityEvents,
  userSessions,
} from '../src/modules/auth/admin-sessions.service';
import { passkeySignInOptions, signInWithPasskey } from '../src/modules/auth/passkey.service';
import { signInWithPassword } from '../src/modules/auth/password.service';
import { sessionOverview } from '../src/modules/auth/overview';
import { authenticateSession } from '../src/modules/auth/session.service';
import { stopSenderBoss } from '../src/platform/jobs';
import { assignRole, createPasskey, createUnit, createUser, createUserWithPassword, system } from './helpers';

let unitA: string;
let unitB: string;
beforeAll(async () => {
  unitA = await createUnit('AAA');
  unitB = await createUnit('ABB');
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

const client = { ip: '203.0.113.40', userAgent: 'Mozilla/5.0 (Macintosh) Chrome/140.0' };
const PASSWORD = 'correct horse battery';
const NEW = 'a brand new passphrase';
const minutes = (n: number, from = new Date()) => new Date(from.getTime() + n * 60_000);

async function passwordUser(role?: string, unit = unitA, now = new Date()) {
  const user = await createUserWithPassword(PASSWORD);
  if (role) await assignRole(user.id, role, role === 'SA' ? undefined : unit);
  const signedIn = await signInWithPassword({ email: user.email, password: PASSWORD, client, now });
  return { ...user, ...signedIn, state: await authenticateSession(signedIn.sessionToken, { now }) };
}
const contextOf = async (user: { id: string; sessionId: string }) => buildAuthContext(user.id, { sessionId: user.sessionId });

describe('the own security page', () => {
  it('shows passkeys, password state, sessions and devices, with the person’s own IP addresses', async () => {
    const user = await passwordUser();
    await createPasskey(user.id, 'iPhone 15');
    await signInWithPassword({
      email: user.email,
      password: PASSWORD,
      client: { ...client, ip: '203.0.113.41' },
      deviceKey: user.deviceKey,
    });
    const view = await accountSecurity(user.state);
    expect(view.passkeys.map((p) => p.name)).toEqual(['iPhone 15']);
    expect(view.password.set).toBe(true);
    expect(view.sessions.map((s) => s.current).sort()).toEqual([false, true]);
    expect(view.sessions.map((s) => s.ip).sort()).toEqual(['203.0.113.40', '203.0.113.41']);
    expect(view.devices).toHaveLength(1);
    expect(view.devices[0]).toMatchObject({ label: 'Chrome on Mac', current: true });
  });

  it('renames a passkey; removing one needs a recent check and stops it from signing in', async () => {
    const start = new Date();
    const user = await passwordUser(undefined, unitA, start);
    const authenticator = await createPasskey(user.id, 'Old name');
    const passkeyId = (await accountSecurity(user.state)).passkeys[0]?.id as string;
    expect(await renamePasskey(user.state, passkeyId, 'Work phone')).toEqual({ id: passkeyId, name: 'Work phone' });

    const stranger = await passwordUser();
    await expect(renamePasskey(stranger.state, passkeyId, 'Mine now')).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    await expect(removePasskey(stranger.state, passkeyId, client)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const stale = await authenticateSession(user.sessionToken, { now: minutes(10, start) });
    await expect(removePasskey(stale, passkeyId, client, minutes(10, start))).rejects.toMatchObject({ code: 'STEP_UP_REQUIRED' });
    await removePasskey(user.state, passkeyId, client, start);
    const { challengeId, options } = await passkeySignInOptions();
    await expect(signInWithPasskey({ challengeId, response: authenticator.get(options), client })).rejects.toMatchObject({
      code: 'PASSKEY_VERIFICATION_FAILED',
    });
  });

  it('an account that needs a passkey cannot remove its last one', async () => {
    const user = await createUserWithPassword(PASSWORD, { kind: 'TAX_OFFICE', passkeyRequired: true });
    await createPasskey(user.id);
    const signedIn = await signInWithPassword({ email: user.email, password: PASSWORD, client });
    const state = await authenticateSession(signedIn.sessionToken, { allowRestricted: true });
    const passkeyId = (await accountSecurity(state)).passkeys[0]?.id as string;
    await expect(removePasskey(state, passkeyId, client)).rejects.toMatchObject({ code: 'LAST_PASSKEY_REQUIRED', status: 409 });
  });

  it('changing the password needs the current one and ends every other session', async () => {
    const user = await passwordUser();
    const other = await signInWithPassword({ email: user.email, password: PASSWORD, client });
    await expect(changePassword(user.state, { currentPassword: 'nope', password: NEW, passwordRepeat: NEW }, client)).rejects.toMatchObject(
      { code: 'CURRENT_PASSWORD_WRONG', status: 422 },
    );
    await expect(
      changePassword(user.state, { currentPassword: PASSWORD, password: 'short', passwordRepeat: 'short' }, client),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(await changePassword(user.state, { currentPassword: PASSWORD, password: NEW, passwordRepeat: NEW }, client)).toEqual({
      endedSessions: 1,
    });
    await expect(authenticateSession(other.sessionToken)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect((await authenticateSession(user.sessionToken)).locked).toBe(false);
    await signInWithPassword({ email: user.email, password: NEW, client });
  });

  it('changing the password can keep the other sessions when the person unticks the box', async () => {
    const user = await passwordUser();
    const other = await signInWithPassword({ email: user.email, password: PASSWORD, client });
    expect(
      await changePassword(user.state, { currentPassword: PASSWORD, password: NEW, passwordRepeat: NEW, endOtherSessions: false }, client),
    ).toEqual({ endedSessions: 0 });
    expect((await authenticateSession(other.sessionToken)).locked).toBe(false);
  });

  it('a passkey-only account sets a first password after a recent check, without a current one', async () => {
    const userId = await createUser();
    const authenticator = await createPasskey(userId);
    const start = new Date();
    const options = await passkeySignInOptions(start);
    const signedIn = await signInWithPasskey({
      challengeId: options.challengeId,
      response: authenticator.get(options.options),
      client,
      now: start,
    });
    const stale = await authenticateSession(signedIn.sessionToken, { now: minutes(10, start) });
    await expect(changePassword(stale, { password: NEW, passwordRepeat: NEW }, client, minutes(10, start))).rejects.toMatchObject({
      code: 'STEP_UP_REQUIRED',
    });
    const fresh = await authenticateSession(signedIn.sessionToken, { now: start });
    await changePassword(fresh, { password: NEW, passwordRepeat: NEW }, client, start);
    expect((await accountSecurity(fresh)).password.set).toBe(true);
  });

  it('ends own sessions one by one or all others, and forgets a device with its sessions', async () => {
    const user = await passwordUser();
    const second = await signInWithPassword({ email: user.email, password: PASSWORD, client });
    const third = await signInWithPassword({ email: user.email, password: PASSWORD, client });
    await expect(endOwnSession((await passwordUser()).state, second.sessionId, client)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await endOwnSession(user.state, second.sessionId, client);
    await expect(authenticateSession(second.sessionToken)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(await endOtherSessions(user.state, client)).toEqual({ ended: 1 });
    await expect(authenticateSession(third.sessionToken)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });

    const deviceId = (await accountSecurity(user.state)).devices.find((d) => d.current)?.id as string;
    await removeOwnDevice(user.state, deviceId, client);
    await expect(authenticateSession(user.sessionToken)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect((await system((tx) => tx.session.findUniqueOrThrow({ where: { id: user.sessionId } }))).endReason).toBe('DEVICE_REMOVED');
  });

  it('stores language, theme and start hotel; refuses a language that is not switched on and a hotel outside the area', async () => {
    const user = await passwordUser('LA');
    const ctx = await contextOf(user);
    expect(await updatePreferences(user.state, ctx, { locale: 'en', theme: 'DARK', defaultUnitId: unitA })).toEqual({
      locale: 'en',
      theme: 'DARK',
      // Slice 2g: the larger text, off until chosen.
      largeText: false,
      defaultUnitId: unitA,
      startAllHotels: false,
      // D-3: the display filter starts at "Admin", which hides nothing, also on a row made by another setting.
      displayFilter: 'ADMIN',
    });
    // N-3: the filter is a display choice that is kept; the overview carries it, and no right changes.
    expect((await sessionOverview(user.state)).user.displayFilter).toBe('ADMIN');
    expect((await updatePreferences(user.state, ctx, { displayFilter: 'PERSONAL' })).displayFilter).toBe('PERSONAL');
    const filtered = await sessionOverview(user.state);
    expect(filtered.user.displayFilter).toBe('PERSONAL');
    expect(filtered.menu).toContain('employees');
    expect(filtered.permissions?.[unitA]).toContain('hr.employee_edit');
    await expect(updatePreferences(user.state, ctx, { locale: 'tr' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 400 });
    await expect(updatePreferences(user.state, ctx, { defaultUnitId: unitB })).rejects.toMatchObject({
      code: 'UNIT_OUT_OF_SCOPE',
      status: 403,
    });
    await expect(updatePreferences(user.state, ctx, { startAllHotels: true })).rejects.toMatchObject({ code: 'UNIT_OUT_OF_SCOPE' });
  });

  it('the nightly cleanup removes spent challenges and ends sessions past their lifetime', async () => {
    const start = new Date();
    const user = await passwordUser(undefined, unitA, start);
    await passkeySignInOptions(start);
    const result = await cleanupAuth(minutes(31 * 24 * 60, start));
    expect(result.challenges).toBeGreaterThanOrEqual(1);
    expect(result.sessionsEnded).toBeGreaterThanOrEqual(1);
    expect((await system((tx) => tx.session.findUniqueOrThrow({ where: { id: user.sessionId } }))).endReason).toBe('EXPIRED');
  });
});

describe('session administration (SA-07)', () => {
  it('a hotel director sees the accounts of their hotel only; wider and other accounts are "not found"', async () => {
    const director = await passwordUser('LA');
    const sameHotel = await passwordUser('EMP');
    const otherHotel = await passwordUser('EMP', unitB);
    const bothHotels = await passwordUser('EMP');
    await assignRole(bothHotels.id, 'EMP', unitB);
    const superAdmin = await passwordUser('SA');
    // The context is built at request time, after the accounts exist.
    const ctx = await contextOf(director);

    const view = await userSessions(ctx, sameHotel.id);
    expect(view.user).toMatchObject({ id: sameHotel.id, kind: 'INTERNAL' });
    expect(view.sessions).toHaveLength(1);
    expect(view.sessions[0]).toMatchObject({ ip: client.ip, device: 'Chrome on Mac' });
    expect(view.events.map((e) => e.type)).toEqual(expect.arrayContaining(['LOGIN_SUCCEEDED', 'NEW_DEVICE']));
    expect(view.hiddenFields).toEqual([]);
    for (const hidden of [otherHotel, bothHotels, superAdmin]) {
      await expect(userSessions(ctx, hidden.id)).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    }
    const all = await contextOf(superAdmin);
    for (const visible of [sameHotel, otherHotel, bothHotels, director])
      expect((await userSessions(all, visible.id)).sessions.length).toBeGreaterThan(0);
  });

  it('needs the right to manage sessions', async () => {
    const employee = await passwordUser('EMP');
    const colleague = await passwordUser('EMP');
    const ctx = await contextOf(employee);
    await expect(userSessions(ctx, colleague.id)).rejects.toMatchObject({ code: 'PERMISSION_DENIED', status: 403 });
    await expect(adminEndSession(ctx, colleague.sessionId, client)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(listSecurityEvents(ctx, {})).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('ends one session, with an audit entry; ending it again changes nothing', async () => {
    const director = await passwordUser('LA');
    const employee = await passwordUser('EMP');
    const stranger = await passwordUser('EMP', unitB);
    const ctx = await contextOf(director);
    await adminEndSession(ctx, employee.sessionId, client);
    await adminEndSession(ctx, employee.sessionId, client);
    await expect(authenticateSession(employee.sessionToken)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    const session = await system((tx) => tx.session.findUniqueOrThrow({ where: { id: employee.sessionId } }));
    expect(session).toMatchObject({ endReason: 'ENDED_BY_ADMIN', endedById: director.id });
    const audits = await system((tx) => tx.auditEntry.findMany({ where: { entityId: employee.id, actorUserId: director.id } }));
    expect(audits).toHaveLength(1);

    await expect(adminEndSession(ctx, stranger.sessionId, client)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(adminEndSession(ctx, newId(), client)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('"end all sessions" ends every session of the person, but not the admin’s own current one', async () => {
    const director = await passwordUser('LA');
    const employee = await passwordUser('EMP');
    await signInWithPassword({ email: employee.email, password: PASSWORD, client });
    expect(await adminEndAllSessions(await contextOf(director), employee.id, client, 'Phone lost')).toEqual({ ended: 2 });

    const superAdmin = await passwordUser('SA');
    const second = await signInWithPassword({ email: superAdmin.email, password: PASSWORD, client });
    expect(await adminEndAllSessions(await contextOf(superAdmin), superAdmin.id, client)).toEqual({ ended: 1 });
    expect((await authenticateSession(superAdmin.sessionToken)).locked).toBe(false);
    await expect(authenticateSession(second.sessionToken)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('removes a device and its sessions', async () => {
    const director = await passwordUser('LA');
    const employee = await passwordUser('EMP');
    const deviceId = (await accountSecurity(employee.state)).devices[0]?.id as string;
    await adminRevokeDevice(await contextOf(director), deviceId, client);
    await expect(authenticateSession(employee.sessionToken)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await expect(adminRevokeDevice(await contextOf(director), deviceId, client)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('the security log: a hotel director sees their hotel’s accounts; attempts on unknown addresses are group level', async () => {
    const unit = await createUnit('ALG');
    const director = await passwordUser('LA', unit);
    const employee = await passwordUser('EMP', unit);
    const unknown = `nobody-${newId()}@example.test`;
    await signInWithPassword({ email: unknown, password: 'x', client }).catch(() => undefined);
    for (let i = 0; i < 5; i += 1) await signInWithPassword({ email: employee.email, password: 'nope', client }).catch(() => undefined);

    const ctx = await contextOf(director);
    const own = await listSecurityEvents(ctx, { limit: 200 });
    const users = new Set(own.events.map((e) => e.userId));
    expect(users).toEqual(new Set([director.id, employee.id]));
    expect(own.events.some((e) => e.emailAttempted === unknown)).toBe(false);

    const suspicious = await listSecurityEvents(ctx, { suspicious: true });
    expect(suspicious.events.map((e) => e.type)).toEqual(['ACCOUNT_TEMP_LOCKED']);

    const first = await listSecurityEvents(ctx, { userId: employee.id, limit: 3 });
    expect(first.events).toHaveLength(3);
    expect(first.nextCursor).not.toBeNull();
    const second = await listSecurityEvents(ctx, { userId: employee.id, limit: 3, cursor: first.nextCursor as string });
    const ids = [...first.events, ...second.events].map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    await expect(listSecurityEvents(ctx, { cursor: 'garbage' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    const superAdmin = await passwordUser('SA');
    // Review 06, F-26: every page of the log, not the newest 200 of the shared database.
    const adminCtx = await contextOf(superAdmin);
    let found = false;
    let cursor: string | undefined;
    for (let page = 0; page < 200 && !found; page += 1) {
      const part = await listSecurityEvents(adminCtx, { limit: 200, ...(cursor ? { cursor } : {}) });
      found = part.events.some((e) => e.emailAttempted === unknown && e.userId === null);
      if (!part.nextCursor) break;
      cursor = part.nextCursor;
    }
    expect(found).toBe(true);
  });
});
