// The master data routes (slice 2a part 3): wiring, validation, the id rule for creates, the HTTP
// status of each declared error and what the answers carry. The rules themselves are tested in
// packages/core/tests/masterdata.test.ts.
import { disconnectDb, newId } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword } from '@elisapart/core/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as deactivateDepartment } from '../app/api/v1/admin/departments/[id]/deactivate/route';
import { POST as reactivateDepartment } from '../app/api/v1/admin/departments/[id]/reactivate/route';
import { PUT as putDepartment } from '../app/api/v1/admin/departments/[id]/route';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { GET as listValues } from '../app/api/v1/master-lists/[key]/values/route';
import { GET as listLists } from '../app/api/v1/master-lists/route';
import { POST as deactivateValue } from '../app/api/v1/master-values/[id]/deactivate/route';
import { POST as reactivateValue } from '../app/api/v1/master-values/[id]/reactivate/route';
import { POST as reviewValue } from '../app/api/v1/master-values/[id]/review/route';
import { GET as getValue, PATCH as patchValue, PUT as putValue } from '../app/api/v1/master-values/[id]/route';
import { GET as pickValues } from '../app/api/v1/pick/values/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
const LIST = 'employee-function';
let unitA: string;
let unitB: string;
let admin: string;
let directorA: string;
let directorB: string;
let employee: string;

const request = (method: string, path: string, options: { body?: unknown; cookie?: string } = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...(options.cookie ? { cookie: options.cookie } : {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });

async function signedIn(role: string, unit?: string) {
  const user = await createUserWithPassword(PASSWORD);
  await assignRole(user.id, role, unit);
  const response = await passwordSignIn(request('POST', '/api/v1/auth/password', { body: { email: user.email, password: PASSWORD } }));
  return response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
}

const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const error = async (response: Response) =>
  ((await response.json()) as { error: { code: string; details: { field?: string; code: string; message: string }[] } }).error;
const data = async <T>(response: Response) => ((await response.json()) as { data: T }).data;
let counter = 0;
const name = (word: string) => `${word} ${Date.now().toString(36)}r${(counter += 1)}`;

interface Value {
  id: string;
  label: string;
  version: number;
  active: boolean;
  origin: string;
  reviewStatus: string;
}

async function add(cookie: string, body: Record<string, unknown>, id = newId()) {
  return putValue(request('PUT', `/api/v1/master-values/${id}`, { cookie, body: { listKey: LIST, ...body } }), params({ id }));
}
const central = async (label = name('Zentral')) => data<Value>(await add(admin, { label }));
const post = (handler: typeof deactivateValue, action: string, id: string, cookie: string, body: Record<string, unknown>) =>
  handler(request('POST', `/api/v1/master-values/${id}/${action}`, { cookie, body }), params({ id }));

beforeAll(async () => {
  unitA = await createUnit('XVA');
  unitB = await createUnit('XVB');
  admin = await signedIn('SA');
  directorA = await signedIn('LA', unitA);
  directorB = await signedIn('LA', unitB);
  employee = await signedIn('EMP', unitA);
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('master data routes', () => {
  it('a signed-out caller is refused on every route', async () => {
    const id = newId();
    const responses = await Promise.all([
      listLists(request('GET', '/api/v1/master-lists')),
      listValues(request('GET', `/api/v1/master-lists/${LIST}/values`), params({ key: LIST })),
      putValue(request('PUT', `/api/v1/master-values/${id}`, { body: { listKey: LIST, label: 'x' } }), params({ id })),
      getValue(request('GET', `/api/v1/master-values/${id}`), params({ id })),
      patchValue(request('PATCH', `/api/v1/master-values/${id}`, { body: { version: 1 } }), params({ id })),
      post(deactivateValue, 'deactivate', id, '', { version: 1 }),
      post(reactivateValue, 'reactivate', id, '', { version: 1 }),
      post(reviewValue, 'review', id, '', { version: 1, outcome: 'KEEP_LOCAL', note: 'x' }),
      pickValues(request('GET', `/api/v1/pick/values?listKey=${LIST}&unitId=${unitA}`)),
      deactivateDepartment(request('POST', `/api/v1/admin/departments/${id}/deactivate`, { body: { version: 1 } }), params({ id })),
    ]);
    expect(responses.map((response) => response.status)).toEqual(Array(10).fill(401));
  });

  it('lists: the catalogue, and the values of one list with their page', async () => {
    const lists = await data<{ lists: { key: string; storage: string }[]; may: { central: boolean } }>(
      await listLists(request('GET', '/api/v1/master-lists', { cookie: admin })),
    );
    expect(lists.lists.map((list) => list.key)).toContain(LIST);
    expect(lists.may.central).toBe(true);
    expect((await listLists(request('GET', `/api/v1/master-lists?unitId=${unitA}`, { cookie: employee }))).status).toBe(403);
    const made = await central();
    const values = (q: string, cookie = admin, key = LIST) =>
      listValues(request('GET', `/api/v1/master-lists/${key}/values?${q}`, { cookie }), params({ key }));
    const page = await values(`q=${encodeURIComponent(made.label)}&limit=10`);
    expect(page.status).toBe(200);
    const body = (await page.json()) as { data: { items: Value[]; sort: string }; meta: { pagination: { page: number; total: number } } };
    expect(body.data.items.map((value) => value.id)).toEqual([made.id]);
    expect(body.data.sort).toBe('name');
    expect(body.meta.pagination).toMatchObject({ page: 1, total: 1 });
    for (const q of ['sort=code', 'status=gone', 'limit=0', 'limit=101', 'page=0', 'unitId=x', `q=${'q'.repeat(101)}`])
      expect((await values(q)).status, q).toBe(400);
    expect((await values('', admin, 'Not_A_Key')).status).toBe(400);
    expect((await values('', admin, 'no-such-list')).status).toBe(404);
    expect((await values('', admin, 'department')).status).toBe(404);
    expect((await values(`unitId=${unitB}`, directorA)).status).toBe(403);
  });

  it('create: 201 with the value, only under a version 7 id, valid fields; the same request again returns it', async () => {
    const id = newId();
    const label = name('Neu');
    const created = await add(admin, { label, labelEn: 'New', synonyms: ['Frisch'] }, id);
    expect(created.status).toBe(201);
    expect(await data<Value>(created)).toMatchObject({ id, label, origin: 'CENTRAL', active: true });
    expect((await add(admin, { label: 'Other' }, id)).status).toBe(201);
    const v4 = randomUUID();
    expect(
      (
        await putValue(
          request('PUT', `/api/v1/master-values/${v4}`, { cookie: admin, body: { listKey: LIST, label: name('V4') } }),
          params({ id: v4 }),
        )
      ).status,
    ).toBe(400);
    for (const body of [
      { label: '' },
      { label: 'x'.repeat(81) },
      { label: name('Viele'), synonyms: Array.from({ length: 21 }, (_, n) => `s${n}`) },
      { label: name('Liste'), listKey: 'Bad Key' },
      { label: name('Haus'), unitId: 'x' },
    ])
      expect((await add(admin, body)).status, JSON.stringify(body).slice(0, 60)).toBe(400);
    expect((await add(admin, { label: name('Fremd'), listKey: 'no-such-list' })).status).toBe(404);
    expect((await add(directorA, { label: name('Zentral von A') })).status).toBe(403);
    expect((await add(employee, { label: name('Lokal'), unitId: unitA, centralMappingId: id })).status).toBe(403);
  });

  it('each declared error has its status and names its field', async () => {
    const parent = await central();
    // 409 VALUE_NAME_TAKEN
    const taken = await add(admin, { label: parent.label.toUpperCase() });
    expect(taken.status).toBe(409);
    expect(await error(taken)).toMatchObject({ code: 'VALUE_NAME_TAKEN', details: [{ field: 'label' }] });
    // 422 CENTRAL_MAPPING_REQUIRED
    const unmapped = await add(directorA, { label: name('Ohne'), unitId: unitA });
    expect(unmapped.status).toBe(422);
    expect((await error(unmapped)).code).toBe('CENTRAL_MAPPING_REQUIRED');
    // 409 SYNONYM_OF_CENTRAL, naming the central value
    const synonym = await add(directorA, { label: parent.label, unitId: unitA, centralMappingId: parent.id });
    expect(synonym.status).toBe(409);
    expect(await error(synonym)).toMatchObject({
      code: 'SYNONYM_OF_CENTRAL',
      details: [{ field: 'label', code: parent.id, message: parent.label }],
    });
    // A local value, then 409 VALUE_HAS_MAPPINGS on its central value
    const mine = await data<Value>(await add(directorA, { label: name('Lokal'), unitId: unitA, centralMappingId: parent.id }));
    expect(mine).toMatchObject({ origin: 'LOCAL', reviewStatus: 'PENDING' });
    const seen = await data<Value>(
      await getValue(request('GET', `/api/v1/master-values/${parent.id}`, { cookie: admin }), params({ id: parent.id })),
    );
    const mapped = await post(deactivateValue, 'deactivate', parent.id, admin, { version: seen.version });
    expect(mapped.status).toBe(409);
    expect(await error(mapped)).toMatchObject({ code: 'VALUE_HAS_MAPPINGS', details: [{ field: 'replacedById', code: '1' }] });
    // 409 VERSION_CONFLICT, 409 INVALID_STATE
    expect(
      (
        await patchValue(
          request('PATCH', `/api/v1/master-values/${mine.id}`, { cookie: directorA, body: { version: 99, label: name('Alt') } }),
          params({ id: mine.id }),
        )
      ).status,
    ).toBe(409);
    expect((await error(await post(reactivateValue, 'reactivate', mine.id, directorA, { version: mine.version }))).code).toBe(
      'INVALID_STATE',
    );
    // Another hotel: 404 on read and on change; an employee of the hotel: 403.
    expect(
      (await getValue(request('GET', `/api/v1/master-values/${mine.id}`, { cookie: directorB }), params({ id: mine.id }))).status,
    ).toBe(404);
    expect((await post(deactivateValue, 'deactivate', mine.id, directorB, { version: mine.version })).status).toBe(404);
    expect((await getValue(request('GET', `/api/v1/master-values/${mine.id}`, { cookie: employee }), params({ id: mine.id }))).status).toBe(
      403,
    );
    // The review: only Central, with a reason, one of three outcomes.
    expect(
      (await post(reviewValue, 'review', mine.id, directorA, { version: mine.version, outcome: 'KEEP_LOCAL', note: 'x' })).status,
    ).toBe(403);
    expect((await post(reviewValue, 'review', mine.id, admin, { version: mine.version, outcome: 'DELETE', note: 'x' })).status).toBe(400);
    const noReason = await post(reviewValue, 'review', mine.id, admin, { version: mine.version, outcome: 'KEEP_LOCAL' });
    expect(noReason.status).toBe(400);
    expect(await error(noReason)).toMatchObject({ code: 'VALIDATION_ERROR', details: [{ field: 'note' }] });
    const kept = await post(reviewValue, 'review', mine.id, admin, { version: mine.version, outcome: 'KEEP_LOCAL', note: 'Nur hier.' });
    expect(kept.status).toBe(200);
    expect((await data<Value>(kept)).reviewStatus).toBe('KEPT_LOCAL');
  });

  it('change, deactivate and reactivate answer the value; picking answers values with what is hidden', async () => {
    const made = await central();
    const renamed = await patchValue(
      request('PATCH', `/api/v1/master-values/${made.id}`, { cookie: admin, body: { version: made.version, labelEn: 'English name' } }),
      params({ id: made.id }),
    );
    expect(await data<{ labelEn: string; version: number }>(renamed)).toMatchObject({ labelEn: 'English name', version: made.version + 1 });
    expect(
      (
        await patchValue(
          request('PATCH', `/api/v1/master-values/${made.id}`, { cookie: admin, body: { label: 'x' } }),
          params({ id: made.id }),
        )
      ).status,
    ).toBe(400);
    const pick = (q: string, cookie = employee) => pickValues(request('GET', `/api/v1/pick/values?${q}`, { cookie }));
    const offered = await pick(`listKey=${LIST}&unitId=${unitA}&q=${encodeURIComponent(made.label)}`);
    const offeredBody = (await offered.json()) as {
      data: { id: string }[];
      meta: { nextCursor: string | null; hiddenDeactivated: number };
    };
    expect(offeredBody.data.map((value) => value.id)).toEqual([made.id]);
    expect(offeredBody.meta.nextCursor).toBeNull();
    const off = await post(deactivateValue, 'deactivate', made.id, admin, { version: made.version + 1 });
    expect((await data<Value>(off)).active).toBe(false);
    const after = (await (await pick(`listKey=${LIST}&unitId=${unitA}&q=${encodeURIComponent(made.label)}`)).json()) as typeof offeredBody;
    expect(after.data).toEqual([]);
    expect(after.meta.hiddenDeactivated).toBe(offeredBody.meta.hiddenDeactivated + 1);
    expect((await data<Value>(await post(reactivateValue, 'reactivate', made.id, admin, { version: made.version + 2 }))).active).toBe(true);
    // Picking: both names needed, the hotel must be the caller's, the marker a number.
    expect((await pick(`listKey=${LIST}`)).status).toBe(400);
    expect((await pick(`unitId=${unitA}`)).status).toBe(400);
    expect((await pick(`listKey=${LIST}&unitId=${unitA}&cursor=abc`)).status).toBe(400);
    expect((await pick(`listKey=${LIST}&unitId=${unitB}`)).status).toBe(404);
    expect((await pick(`listKey=department&unitId=${unitA}`)).status).toBe(404);
  });

  it('a department goes out of the central list and back, only for Central', async () => {
    const id = newId();
    const created = await putDepartment(
      request('PUT', `/api/v1/admin/departments/${id}`, {
        cookie: admin,
        body: { code: `V${Date.now().toString(36).slice(-5)}`, name: name('Abteilung') },
      }),
      params({ id }),
    );
    const department = await data<{ version: number }>(created);
    const act = (handler: typeof deactivateDepartment, action: string, cookie: string, body: unknown) =>
      handler(request('POST', `/api/v1/admin/departments/${id}/${action}`, { cookie, body }), params({ id }));
    expect((await act(deactivateDepartment, 'deactivate', directorA, { version: department.version })).status).toBe(403);
    expect((await act(deactivateDepartment, 'deactivate', admin, {})).status).toBe(400);
    const out = await act(deactivateDepartment, 'deactivate', admin, { version: department.version });
    expect(await data<{ active: boolean }>(out)).toMatchObject({ active: false });
    expect((await error(await act(deactivateDepartment, 'deactivate', admin, { version: department.version + 1 }))).code).toBe(
      'INVALID_STATE',
    );
    const back = await act(reactivateDepartment, 'reactivate', admin, { version: department.version + 1 });
    expect(await data<{ active: boolean }>(back)).toMatchObject({ active: true });
  });
});
