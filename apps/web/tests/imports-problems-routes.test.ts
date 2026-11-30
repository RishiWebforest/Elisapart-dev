// The routes of slice 2g part 3: the data import and "Report a problem". Wiring, validation, who may call
// them. The rules are tested in packages/core/tests/imports-problems.test.ts.
import { disconnectDb, newId, runImport, validateImport } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { POST as execute } from '../app/api/v1/imports/[id]/execute/route';
import { GET as getImport, PUT as putImport } from '../app/api/v1/imports/[id]/route';
import { GET as getTemplate } from '../app/api/v1/imports/templates/[type]/route';
import { GET as getScreenshot } from '../app/api/v1/problem-reports/[id]/screenshot/route';
import { PUT as putReport } from '../app/api/v1/problem-reports/[id]/route';
import { GET as getReportSettings } from '../app/api/v1/problem-reports/settings/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unit: string;
let admin: { cookie: string; id: string };
let director: { cookie: string; id: string };

const request = (method: string, path: string, cookie?: string, body?: unknown, raw?: BodyInit) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, 'content-type': raw ? 'text/csv' : 'application/json', ...(cookie ? { cookie } : {}) },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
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
const errorCode = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code;

beforeAll(async () => {
  unit = await createUnit('IPR');
  admin = await signedIn('SA');
  director = await signedIn('LA', unit);
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('import routes', () => {
  it('upload, check, import; a file without the columns; a hotel director may not', async () => {
    const tag = newId().slice(-5);
    const id = newId();
    const query = `?type=list-values&listKey=document-type&sourceNote=Liste&fileName=typen.csv`;
    const uploaded = await putImport(
      request('PUT', `/api/v1/imports/${id}${query}`, admin.cookie, undefined, `label\nAusweis ${tag}\n`),
      params({ id }),
    );
    expect(uploaded.status).toBe(202);
    await validateImport({ jobId: id });
    const checked = await data<{ job: { state: string; version: number }; rows: unknown[] }>(
      await getImport(request('GET', `/api/v1/imports/${id}`, admin.cookie), params({ id })),
    );
    expect(checked.job.state).toBe('VALIDATED');
    expect((await execute(request('POST', '/x', admin.cookie, { version: checked.job.version }), params({ id }))).status).toBe(202);
    await runImport({ jobId: id });
    const done = await data<{ job: { state: string; counts: { imported: number } } }>(
      await getImport(request('GET', `/api/v1/imports/${id}`, admin.cookie), params({ id })),
    );
    expect(done.job).toMatchObject({ state: 'IMPORTED', counts: { imported: 1 } });

    const other = newId();
    const wrong = await putImport(
      request('PUT', `/api/v1/imports/${other}${query}`, admin.cookie, undefined, 'name\nx\n'),
      params({ id: other }),
    );
    expect(wrong.status).toBe(422);
    expect(await errorCode(wrong)).toBe('IMPORT_FILE_INVALID');
    const refused = await putImport(
      request('PUT', `/api/v1/imports/${newId()}${query}`, director.cookie, undefined, 'label\nx\n'),
      params({ id: newId() }),
    );
    expect(await errorCode(refused)).toBe('PERMISSION_DENIED');
    const template = await getTemplate(request('GET', '/x', admin.cookie), params({ type: 'list-values' }));
    expect(template.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(await errorCode(await getTemplate(request('GET', '/x', director.cookie), params({ type: 'list-values' })))).toBe(
      'PERMISSION_DENIED',
    );
  });
});

describe('problem report routes', () => {
  it('sent with a screenshot; the picture for the Super Admin only; the settings', async () => {
    expect(await data(await getReportSettings(request('GET', '/x', director.cookie)))).toEqual({
      screenshotDefault: false,
      maxScreenshotBytes: 3_000_000,
    });
    const id = newId();
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
    const sent = await putReport(
      request('PUT', '/x', director.cookie, {
        area: 'Aufgaben',
        page: '/tasks',
        occurredAt: new Date().toISOString(),
        description: 'Die Liste der Aufgaben bleibt leer.',
        screenshot: { type: 'image/png', base64: png },
        activeUnitId: unit,
      }),
      params({ id }),
    );
    expect(sent.status).toBe(201);
    expect((await data<{ reference: string }>(sent)).reference).toMatch(/^P-/);
    const picture = await getScreenshot(request('GET', '/x', admin.cookie), params({ id }));
    expect(picture.headers.get('content-type')).toBe('image/png');
    expect(await errorCode(await getScreenshot(request('GET', '/x', director.cookie), params({ id })))).toBe('PERMISSION_DENIED');
  });
});
