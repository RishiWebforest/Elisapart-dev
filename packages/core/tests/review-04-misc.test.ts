// Review 04, its probes as marked tests (decision 8 of the review, 30 Nov 2026). Each asserts the correct
// behaviour and is marked as an expected failure until its fix; a fix takes the mark off and changes
// nothing else in the test. Report: docs/reviews/2026-11-30-review-04-review-03-fixes-and-build-step-2.md.
// Probes: views, master data, push, notification rules, board, interfaces.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  changeNotificationRules,
  checkInterfaceNow,
  clearGrantCache,
  disconnectDb,
  grantRight,
  infoBoard,
  listInterfaces,
  listViews,
  markAllNotificationsRead,
  newId,
  runFanout,
  savePushSubscription,
  saveView,
} from '../src';
import { systemScope, withScope } from '../src/db/scope';
import { stopSenderBoss } from '../src/platform/jobs';
import { createMasterValue, getMasterValue, listMasterValues } from '../src/platform/masterdata/masterdata.service';
import { notify } from '../src/platform/notifications/notify';
import { authTx, startSession } from '../src/modules/auth/session.service';
import { deliverNotifications, ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, functionValue } from './helpers';

const out = (line: string) => {
  if (process.env.R4_OUT) appendFileSync(process.env.R4_OUT, `${line}\n`);
};
const owner = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => {
  if (error instanceof AppError) return error.code;
  const e = error as { name?: string; code?: string; message?: string };
  const db = e.message?.match(/Code: `(\w+)`. Message: `([^`]*)`/);
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : (e.message ?? String(error)).slice(0, 200)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );

let unitA: string;
let unitB: string;
let admin: string;
let directorA: string;
let directorB: string;

beforeAll(async () => {
  unitA = await createUnit('ZQK');
  unitB = await createUnit('ZQL');
  admin = await createUser();
  await assignRole(admin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  directorB = await createUser();
  await assignRole(directorB, 'LA', unitB);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('misc probes', () => {
  it('P11 saved views: a hotel default of another hotel', async () => {
    const id = newId();
    await saveView(await as(admin), id, {
      listKey: 'employees',
      name: `Probe A ${newId().slice(-4)}`,
      kind: 'HOTEL_DEFAULT',
      unitId: unitA,
      settings: {},
    });
    const control = (await listViews(await as(directorA), 'employees', unitA)).views.map((v) => v.id).includes(id);
    const result = await answer(listViews(await as(directorB), 'employees', unitA));
    let returned = false;
    if (result === 'ok') returned = (await listViews(await as(directorB), 'employees', unitA)).views.map((v) => v.id).includes(id);
    const obs = `control(A director sees it)=${control} B director call=${result} A default returned to B=${returned}`;
    out(`P11 ${obs}`);
    expect(control, `control ${obs}`).toBe(true);
    expect(returned, `P11 ${obs}`).toBe(false);
  });

  it('P12 master data of another hotel', async () => {
    const reader = await createUser();
    await assignRole(reader, 'LA', unitA);
    await assignRole(reader, 'EMP', unitB);
    clearGrantCache();
    const centralId = await functionValue('Rezeption');
    const local = await createMasterValue(await as(directorB), newId(), {
      listKey: 'employee-function',
      label: `Lokal B ${newId().slice(-6)}`,
      unitId: unitB,
      centralMappingId: centralId,
    });
    const listed = await answer(listMasterValues(await as(reader), 'employee-function', { limit: 100 } as never));
    let inList = false;
    if (listed === 'ok') {
      const list = await listMasterValues(await as(reader), 'employee-function', { q: local.label, limit: 100 } as never);
      inList = list.items.some((item) => item.id === local.id);
    }
    const one = await answer(getMasterValue(await as(reader), local.id));
    const obs = `list call=${listed} B local value in reader's list=${inList} getMasterValue=${one}`;
    out(`P12 ${obs}`);
    expect(inList, `P12a ${obs}`).toBe(false);
    expect(one, `P12b ${obs}`).toBe('NOT_FOUND');
  });

  it('P15 push addresses on the local network', async () => {
    const anna = await createUser();
    await assignRole(anna, 'EMP', unitA);
    clearGrantCache();
    const session = await authTx((tx) =>
      startSession(tx, { user: { id: anna, kind: 'INTERNAL' }, method: 'PASSWORD', client: { ip: '127.0.0.1', userAgent: 'vitest' } }),
    );
    const keys = { p256dh: 'BPublicKeyOfTheDevice', auth: 'authSecret' };
    const results: string[] = [];
    for (const endpoint of ['https://127.0.0.1/x', 'https://10.0.0.12:8443/x', 'https://localhost/x']) {
      results.push(`${endpoint}=${await answer(savePushSubscription(await as(anna), session.sessionId, newId(), { endpoint, ...keys }))}`);
    }
    const control = await answer(
      savePushSubscription(await as(anna), session.sessionId, newId(), {
        endpoint: `https://fcm.googleapis.com/fcm/send/${newId()}`,
        ...keys,
      }),
    );
    const obs = `${results.join(' ; ')} ; control(fcm)=${control}`;
    out(`P15 ${obs}`);
    expect(control, `control ${obs}`).toBe('ok');
    expect(
      results.filter((r) => !r.endsWith('=VALIDATION_ERROR')),
      `P15 ${obs}`,
    ).toEqual([]);
  });

  it('P21 central notification rules with an impossible day', async () => {
    const result = await answer(changeNotificationRules(await as(admin), { values: {}, effectiveFrom: '2027-12-32' } as never));
    const control = await answer(changeNotificationRules(await as(admin), { values: {}, effectiveFrom: dayFromToday(30) } as never));
    const obs = `impossible day=${result} control(valid later day)=${control}`;
    out(`P21 ${obs}`);
    expect(control, `control ${obs}`).toBe('ok');
    expect(result, `P21 ${obs}`).toBe('VALIDATION_ERROR');
  });

  it('P24 mark all as read and a late message', async () => {
    const anna = await createUser();
    await assignRole(anna, 'EMP', unitA);
    clearGrantCache();
    const tell = (at?: string) => ({
      event: 'account.rights.changed',
      recordType: 'User',
      recordId: anna,
      unitId: null,
      recipients: { users: [anna] },
      actorUserId: admin,
      params: { actor: 'Marlene' },
      dedupeKey: `r4:${newId()}`,
      ...(at ? { at } : {}),
    });
    await withScope(systemScope('test'), (tx) => notify(tx, tell() as never));
    await deliverNotifications();
    const board = await infoBoard(await as(anna));
    const all = [...board.pinned, ...board.items];
    if (all.length === 0) throw new Error('setup: no message on the board');
    const T = new Date(
      all
        .map((i) => i.at)
        .sort()
        .at(-1) as string,
    );
    // A message whose change happened before T but is written only now.
    await runFanout(tell(new Date(T.getTime() - 60_000).toISOString()) as never);
    const late = await ownerQuery<{ id: string; created_at: Date }>(
      owner,
      `SELECT id, created_at FROM notifications WHERE recipient_user_id = $1 ORDER BY created_at DESC, id DESC`,
      [anna],
    );
    // Changed with the fix (NT-12): "up to the newest message the screen had" is said by that message's id,
    // not by its time (a time cannot tell a message written later about an earlier change).
    const newestShown = all
      .map((i) => i.id)
      .sort()
      .at(-1) as string;
    const marked = await markAllNotificationsRead(await as(anna), newestShown);
    const after = await ownerQuery<{ id: string; created_at: Date; read_at: Date | null }>(
      owner,
      `SELECT id, created_at, read_at FROM notifications WHERE recipient_user_id = $1 ORDER BY created_at, id`,
      [anna],
    );
    const lateRow = after.find((r) => !all.some((i) => i.id === r.id));
    const obs = `T=${T.toISOString()} messages=${late.length} marked=${marked.marked} late.created_at=${lateRow?.created_at.toISOString()} late.read_at=${lateRow?.read_at?.toISOString() ?? null}`;
    out(`P24 ${obs}`);
    expect(lateRow, `setup ${obs}`).toBeDefined();
    expect(lateRow?.read_at ?? null, `P24 ${obs}`).toBeNull();
  });

  it('P25 a hotel-scoped interface manager presses Check now', async () => {
    const manager = await createUser();
    await assignRole(manager, 'LA', unitA);
    const granted = await answer(
      grantRight(await as(admin), { stepUpAt: new Date() }, manager, newId(), {
        permissionKey: 'admin.interfaces_manage',
        effect: 'GRANT',
        recordScope: 'ALL',
        scopeType: 'UNIT',
        scopeUnitId: unitA,
        validTo: dayFromToday(30),
        reason: 'probe',
      } as never),
    );
    clearGrantCache();
    const list = await listInterfaces(await as(admin));
    const email = list.find((row) => row.key === 'email');
    if (!email) throw new Error('setup: no email interface');
    const result = await answer(
      checkInterfaceNow(await as(manager), email.id, { email: async () => ({ ok: true, runsAs: 'memory' }) } as never),
    );
    const obs = `grantRight=${granted} checkInterfaceNow=${result}`;
    out(`P25 ${obs}`);
    expect(result.startsWith('non-app-error'), `P25 ${obs}`).toBe(false);
  });
});
