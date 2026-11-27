// The routes of My Approvals (slice 2e part 3): wiring, validation and who sees what. The rules are
// tested in packages/core/tests/approvals.test.ts.
import { buildAuthContext, createMasterValue, disconnectDb, newId } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET as getApproval } from '../app/api/v1/approvals/[id]/route';
import { GET as listApprovals } from '../app/api/v1/approvals/route';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unit: string;
let admin: { cookie: string; id: string };
let director: { cookie: string; id: string };
let valueId: string;

const request = (method: string, path: string, cookie?: string) =>
  new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}) } });

async function signedIn(role: string, unitId?: string) {
  const user = await createUserWithPassword(PASSWORD);
  await assignRole(user.id, role, unitId);
  const response = await passwordSignIn(
    new Request(`${ORIGIN}/api/v1/auth/password`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: PASSWORD }),
    }),
  );
  const cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { cookie, id: user.id };
}
const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const data = async <T>(response: Response) => ((await response.json()) as { data: T }).data;

beforeAll(async () => {
  unit = await createUnit('RAP');
  admin = await signedIn('SA');
  director = await signedIn('LA', unit);
  const central = await createMasterValue(await buildAuthContext(admin.id), newId(), {
    listKey: 'employee-function',
    label: `Zentral ${newId().slice(-6)}`,
  });
  valueId = (
    await createMasterValue(await buildAuthContext(director.id), newId(), {
      listKey: 'employee-function',
      label: `Lokal ${newId().slice(-6)}`,
      unitId: unit,
      centralMappingId: central.id,
    })
  ).id;
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('My Approvals routes', () => {
  it('lists for who reviews, not for the hotel; one request opens for who may decide it', async () => {
    const mine = await listApprovals(request('GET', '/api/v1/approvals?source=masterdata.local-value', admin.cookie));
    expect(mine.status).toBe(200);
    const list = await data<{ items: { id: string; entityId: string }[]; total: number }>(mine);
    const row = list.items.find((item) => item.entityId === valueId);
    expect(row).toBeTruthy();
    expect((await data<{ items: unknown[] }>(await listApprovals(request('GET', '/api/v1/approvals', director.cookie)))).items).toEqual([]);
    expect((await listApprovals(request('GET', '/api/v1/approvals?source=vacation', admin.cookie))).status).toBe(400);
    expect((await listApprovals(request('GET', '/api/v1/approvals'))).status).toBe(401);
    const id = row?.id ?? '';
    expect((await getApproval(request('GET', `/api/v1/approvals/${id}`, admin.cookie), params({ id }))).status).toBe(200);
    expect((await getApproval(request('GET', `/api/v1/approvals/${id}`, director.cookie), params({ id }))).status).toBe(404);
    expect((await getApproval(request('GET', '/api/v1/approvals/nope', admin.cookie), params({ id: 'nope' }))).status).toBe(400);
  });
});
