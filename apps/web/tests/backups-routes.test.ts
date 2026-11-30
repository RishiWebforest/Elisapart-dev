// The routes of slice 2h part 3: the backup runs and "Record restore test". Wiring, validation, who may
// call them. The rules are tested in packages/core/tests/backups.test.ts.
import { disconnectDb, newId, recordBackupRun } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { GET as getBackups } from '../app/api/v1/system/backups/route';
import { PUT as putRestoreTest } from '../app/api/v1/system/restore-tests/[id]/route';
import { GET as getStatus } from '../app/api/v1/system/status/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let admin: { cookie: string; id: string };
let director: { cookie: string; id: string };

const request = (method: string, path: string, cookie?: string, body?: unknown) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function signedIn(role: string, unitId?: string) {
  const user = await createUserWithPassword(PASSWORD);
  await assignRole(user.id, role, unitId);
  const response = await passwordSignIn(request('POST', '/api/v1/auth/password', undefined, { email: user.email, password: PASSWORD }));
  const cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { cookie, id: user.id };
}
const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const data = async <T>(response: Response) => ((await response.json()) as { data: T }).data;
const errorOf = async (response: Response) =>
  ((await response.json()) as { error: { code: string; details: { field: string; code: string }[] } }).error;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());

beforeAll(async () => {
  const unit = await createUnit('BKR');
  admin = await signedIn('SA');
  director = await signedIn('LA', unit);
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('backups and restore tests on System status (BK-2, BK-4, BK-6)', () => {
  it('a reported run is in the list and on System status; a restore test is recorded once; only system administration', async () => {
    const run = await recordBackupRun({
      kind: 'FILES',
      state: 'SUCCEEDED',
      startedAt: new Date(Date.now() - 120_000).toISOString(),
      finishedAt: new Date(Date.now() - 60_000).toISOString(),
      location: 'backups/files/latest.tar',
    });
    const list = await data<{ items: { id: string; kind: string }[]; pagination: { total: number } }>(
      await getBackups(request('GET', '/api/v1/system/backups?kind=FILES&limit=50', admin.cookie)),
    );
    expect(list.items.map((row) => row.id)).toContain(run.id);
    expect(list.items.every((row) => row.kind === 'FILES')).toBe(true);
    expect((await errorOf(await getBackups(request('GET', '/api/v1/system/backups?kind=TAPES', admin.cookie)))).code).toBe(
      'VALIDATION_ERROR',
    );
    expect((await errorOf(await getBackups(request('GET', '/api/v1/system/backups', director.cookie)))).code).toBe('PERMISSION_DENIED');
    expect((await getBackups(request('GET', '/api/v1/system/backups'))).status).toBe(401);

    const status = await data<{
      backups: { files: { state: string; lastRun: { id: string } }; restoreTest: { backups: { id: string }[] } };
    }>(await getStatus(request('GET', '/api/v1/system/status', admin.cookie)));
    expect(status.backups.files).toMatchObject({ state: 'OK', lastRun: { id: run.id } });
    expect(status.backups.restoreTest.backups.map((row) => row.id)).toContain(run.id);

    const id = newId();
    const body = { performedOn: today(), backupRunId: run.id, result: 'PASSED', notes: 'Drei Dokumente geöffnet.' };
    const made = await putRestoreTest(request('PUT', `/api/v1/system/restore-tests/${id}`, admin.cookie, body), params({ id }));
    expect(made.status).toBe(201);
    expect(await data<{ id: string; result: string; nextDueOn: string }>(made)).toMatchObject({ id, result: 'PASSED' });
    // The same id again is the same test.
    const again = await putRestoreTest(
      request('PUT', `/api/v1/system/restore-tests/${id}`, admin.cookie, { ...body, result: 'FAILED' }),
      params({ id }),
    );
    expect((await data<{ result: string }>(again)).result).toBe('PASSED');

    const other = newId();
    const bad = (change: Record<string, unknown>) =>
      putRestoreTest(request('PUT', `/api/v1/system/restore-tests/${other}`, admin.cookie, { ...body, ...change }), params({ id: other }));
    expect((await errorOf(await bad({ performedOn: '30.11.2026' }))).details[0]?.field).toBe('body.performedOn');
    expect((await errorOf(await bad({ result: 'MAYBE' }))).code).toBe('VALIDATION_ERROR');
    expect((await errorOf(await bad({ backupRunId: null }))).details[0]?.field).toBe('backupDescription');
    expect((await errorOf(await bad({ performedOn: '2999-01-01' }))).code).toBe('VALIDATION_ERROR');
    const refused = await putRestoreTest(
      request('PUT', `/api/v1/system/restore-tests/${other}`, director.cookie, body),
      params({ id: other }),
    );
    expect((await errorOf(refused)).code).toBe('PERMISSION_DENIED');
  });
});
