// The routes of slice 2h part 2: the processor register and the interfaces. Wiring, validation, who may
// call them. The rules are tested in packages/core/tests/processors-interfaces.test.ts.
import { disconnectDb, newId } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { POST as checkNow } from '../app/api/v1/interfaces/[id]/check/route';
import { GET as getInterface, PATCH as patchInterface } from '../app/api/v1/interfaces/[id]/route';
import { GET as getInterfaces } from '../app/api/v1/interfaces/route';
import { GET as getProcessor, PATCH as patchProcessor, PUT as putProcessor } from '../app/api/v1/processors/[id]/route';
import { GET as getProcessors } from '../app/api/v1/processors/route';
import { GET as getFiles } from '../app/api/v1/records/[type]/[id]/files/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unit: string;
let admin: { cookie: string; id: string };
let director: { cookie: string; id: string };
let anna: { cookie: string; id: string };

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
  ((await response.json()) as { error: { code: string; message: string; details: { field: string; code: string }[] } }).error;

interface Service {
  id: string;
  name: string;
  state: string;
  core: boolean;
  missing: string[];
  version: number;
}
interface Connection {
  id: string;
  key: string;
  state: string;
  core: boolean;
  lastCheckAt: string | null;
  may: { check: boolean; change: boolean };
  processor: { name: string } | null;
  version: number;
}

beforeAll(async () => {
  unit = await createUnit('PIR');
  admin = await signedIn('SA');
  director = await signedIn('LA', unit);
  anna = await signedIn('EMP', unit);
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('the processor register (PR-1 to PR-6)', () => {
  it('a service is added, read, changed and retired; only who keeps the register may', async () => {
    const id = newId();
    const name = `Übersetzung ${id.slice(-6)}`;
    const body = { name, kind: 'translation', purpose: 'Wissensartikel übersetzen', dataCategories: 'Texte der Artikel' };
    const made = await putProcessor(request('PUT', `/api/v1/processors/${id}`, admin.cookie, body), params({ id }));
    expect(made.status).toBe(201);
    expect(await data<Service>(made)).toMatchObject({
      name,
      state: 'DOCUMENTATION_MISSING',
      core: false,
      missing: ['agreement', 'agreementDate', 'privacy'],
    });

    // Validation: a name is needed, a date is a day, an id is one the page made.
    const invalid = await putProcessor(
      request('PUT', `/api/v1/processors/${newId()}`, admin.cookie, { ...body, name: ' ' }),
      params({ id: newId() }),
    );
    expect((await errorOf(invalid)).code).toBe('VALIDATION_ERROR');
    const badDay = await patchProcessor(
      request('PATCH', `/api/v1/processors/${id}`, admin.cookie, { version: 1, agreementSignedOn: '31.02.2026' }),
      params({ id }),
    );
    expect((await errorOf(badDay)).details[0]?.field).toBe('body.agreementSignedOn');
    const duplicate = await putProcessor(request('PUT', `/api/v1/processors/${newId()}`, admin.cookie, body), params({ id: newId() }));
    expect(duplicate.status).toBe(409);
    expect((await errorOf(duplicate)).code).toBe('DUPLICATE');

    const changed = await data<Service>(
      await patchProcessor(
        request('PATCH', `/api/v1/processors/${id}`, admin.cookie, {
          version: 1,
          agreementSignedOn: '2026-11-12',
          provider: 'Beispiel GmbH',
        }),
        params({ id }),
      ),
    );
    expect(changed).toMatchObject({ missing: ['agreement', 'privacy'], version: 2 });
    expect(
      (
        await errorOf(
          await patchProcessor(request('PATCH', `/api/v1/processors/${id}`, admin.cookie, { version: 1, retired: true }), params({ id })),
        )
      ).code,
    ).toBe('VERSION_CONFLICT');
    // Its documents are files of the register: the place answers for who keeps it, and for nobody else.
    const files = await getFiles(
      request('GET', `/api/v1/records/Processor/${id}/files?purpose=agreement`, admin.cookie),
      params({ type: 'Processor', id }),
    );
    expect(await data<{ files: unknown[]; may: { add: boolean } }>(files)).toMatchObject({ files: [], may: { add: true } });
    expect(
      (
        await getFiles(
          request('GET', `/api/v1/records/Processor/${id}/files?purpose=agreement`, director.cookie),
          params({ type: 'Processor', id }),
        )
      ).status,
    ).toBe(404);

    const list = await data<Service[]>(await getProcessors(request('GET', '/api/v1/processors', admin.cookie)));
    expect(list.filter((row) => row.core)).toHaveLength(3);
    expect(list.some((row) => row.id === id)).toBe(true);
    const retired = await patchProcessor(
      request('PATCH', `/api/v1/processors/${id}`, admin.cookie, { version: 2, retired: true }),
      params({ id }),
    );
    expect(await data<Service>(retired)).toMatchObject({ state: 'RETIRED' });
    // A core service cannot be retired.
    const core = list.find((row) => row.core);
    const refused = await patchProcessor(
      request('PATCH', `/api/v1/processors/${core?.id}`, admin.cookie, { version: core?.version, retired: true }),
      params({ id: core?.id ?? '' }),
    );
    expect(refused.status).toBe(409);
    expect((await errorOf(refused)).code).toBe('PROCESSOR_IN_USE');

    for (const cookie of [director.cookie, anna.cookie]) {
      expect((await errorOf(await getProcessors(request('GET', '/api/v1/processors', cookie)))).code).toBe('PERMISSION_DENIED');
      expect((await errorOf(await getProcessor(request('GET', `/api/v1/processors/${id}`, cookie), params({ id })))).code).toBe(
        'PERMISSION_DENIED',
      );
      expect(
        (await errorOf(await putProcessor(request('PUT', `/api/v1/processors/${newId()}`, cookie, body), params({ id: newId() })))).code,
      ).toBe('PERMISSION_DENIED');
    }
    expect((await getProcessors(request('GET', '/api/v1/processors'))).status).toBe(401);
  });
});

describe('interfaces (IF-3, IF-6 to IF-8)', () => {
  it('the list for the Super Admin and a hotel director; "Check now"; a core service has no switch', async () => {
    const list = await data<Connection[]>(await getInterfaces(request('GET', '/api/v1/interfaces', admin.cookie)));
    expect(list.map((row) => row.key)).toEqual(expect.arrayContaining(['email', 'push', 'file-storage', 'virus-scan']));
    const storage = list.find((row) => row.key === 'file-storage');
    const id = storage?.id ?? '';
    expect(storage).toMatchObject({ core: true, may: { check: true, change: false } });
    expect(storage?.processor?.name).toBeTruthy();
    expect((await errorOf(await getInterfaces(request('GET', '/api/v1/interfaces?state=broken', admin.cookie)))).code).toBe(
      'VALIDATION_ERROR',
    );

    const checked = await data<Connection>(
      await checkNow(request('POST', `/api/v1/interfaces/${id}/check`, admin.cookie, {}), params({ id })),
    );
    expect(checked).toMatchObject({ state: 'ACTIVE' });
    expect(checked.lastCheckAt).not.toBeNull();
    const only = await data<Connection[]>(await getInterfaces(request('GET', '/api/v1/interfaces?state=ACTIVE', admin.cookie)));
    expect(only.some((row) => row.id === id)).toBe(true);
    expect(only.every((row) => row.state === 'ACTIVE')).toBe(true);

    const off = await patchInterface(
      request('PATCH', `/api/v1/interfaces/${id}`, admin.cookie, { version: checked.version, active: false }),
      params({ id }),
    );
    expect(off.status).toBe(409);
    expect((await errorOf(off)).code).toBe('INTERFACE_CORE');

    // A hotel director sees the list, without the register's side of it, and changes nothing.
    const seen = await data<Connection[]>(await getInterfaces(request('GET', '/api/v1/interfaces', director.cookie)));
    expect(seen.find((row) => row.id === id)).toMatchObject({ may: { check: false, change: false }, processor: null });
    expect((await getInterface(request('GET', `/api/v1/interfaces/${id}`, director.cookie), params({ id }))).status).toBe(200);
    expect(
      (await errorOf(await checkNow(request('POST', `/api/v1/interfaces/${id}/check`, director.cookie, {}), params({ id })))).code,
    ).toBe('PERMISSION_DENIED');
    expect(
      (
        await errorOf(
          await patchInterface(
            request('PATCH', `/api/v1/interfaces/${id}`, director.cookie, { version: 1, mode: 'MANUAL' }),
            params({ id }),
          ),
        )
      ).code,
    ).toBe('PERMISSION_DENIED');
    // An employee sees no interfaces at all.
    expect((await errorOf(await getInterfaces(request('GET', '/api/v1/interfaces', anna.cookie)))).code).toBe('PERMISSION_DENIED');
    expect((await getInterface(request('GET', `/api/v1/interfaces/${newId()}`, admin.cookie), params({ id: newId() }))).status).toBe(404);
  });
});
