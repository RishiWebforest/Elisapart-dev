// The routes of slice 2e part 2: task templates for "New task", recurring series, checklist answers,
// "given by me": wiring, validation, the id rule for creates, the answers for missing rights. The rules
// themselves are tested in packages/core/tests/tasks-2e.test.ts.
import { createTemplate, buildAuthContext, newId } from '@elisapart/core';
import { disconnectDb } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword, dayFromToday } from '@elisapart/core/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { POST as endSeries } from '../app/api/v1/task-series/[id]/end/route';
import { GET as getSeries, PATCH as patchSeries, PUT as putSeries } from '../app/api/v1/task-series/[id]/route';
import { GET as listTaskTemplates } from '../app/api/v1/task-templates/route';
import { PATCH as answerItem } from '../app/api/v1/tasks/[id]/checklist/items/[position]/route';
import { GET as getChecklist } from '../app/api/v1/tasks/[id]/checklist/route';
import { POST as completeTask } from '../app/api/v1/tasks/[id]/complete/route';
import { PUT as putTask } from '../app/api/v1/tasks/[id]/route';
import { GET as listTasks } from '../app/api/v1/tasks/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unit: string;
let director: { cookie: string; id: string };
let employee: { cookie: string; id: string };
let checklistTemplate: string;

const request = (method: string, path: string, options: { body?: unknown; cookie?: string } = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...(options.cookie ? { cookie: options.cookie } : {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });

async function signedIn(role: string, unitId?: string) {
  const user = await createUserWithPassword(PASSWORD);
  await assignRole(user.id, role, unitId);
  const response = await passwordSignIn(request('POST', '/api/v1/auth/password', { body: { email: user.email, password: PASSWORD } }));
  const cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { cookie, id: user.id };
}

const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const errorCode = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code;
const data = async <T>(response: Response) => ((await response.json()) as { data: T }).data;

beforeAll(async () => {
  unit = await createUnit('RKA');
  director = await signedIn('LA', unit);
  employee = await signedIn('EMP', unit);
  checklistTemplate = newId();
  await createTemplate(await buildAuthContext(director.id), checklistTemplate, {
    kind: 'CHECKLIST',
    name: `Wäsche ${newId().slice(-6)}`,
    use: 'LOCAL',
    unitId: unit,
    content: {
      title: 'Wäsche zählen',
      description: null,
      reviewRequired: false,
      proofRequired: false,
      compliance: false,
      items: [
        { label: 'Laken', kind: 'NUMBER', photoRequired: false, target: 40 },
        { label: 'Regal', kind: 'CHECK', photoRequired: false, target: null },
      ],
    },
  } as never);
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('task templates, checklists and given by me', () => {
  it('"New task" lists the hotel’s templates; a checklist task is answered item by item', async () => {
    const offered = await listTaskTemplates(request('GET', `/api/v1/task-templates?unitId=${unit}`, { cookie: employee.cookie }));
    expect(offered.status).toBe(200);
    expect((await data<{ id: string }[]>(offered)).map((entry) => entry.id)).toContain(checklistTemplate);
    expect((await listTaskTemplates(request('GET', `/api/v1/task-templates?unitId=nope`, { cookie: employee.cookie }))).status).toBe(400);

    const id = newId();
    const made = await putTask(
      request('PUT', `/api/v1/tasks/${id}`, {
        cookie: director.cookie,
        body: { unitId: unit, title: 'Wäsche', assigneeUserId: employee.id, dueOn: dayFromToday(2), templateId: checklistTemplate },
      }),
      params({ id }),
    );
    expect(made.status).toBe(201);
    expect(await data<{ kind: string }>(made)).toMatchObject({ kind: 'CHECKLIST', checklist: { total: 2 } });

    const run = await getChecklist(request('GET', `/api/v1/tasks/${id}/checklist`, { cookie: employee.cookie }), params({ id }));
    expect(run.status).toBe(200);
    const item = (path: string, body: unknown) =>
      answerItem(
        request('PATCH', `/api/v1/tasks/${id}/checklist/items/${path}`, { cookie: employee.cookie, body }),
        params({ id, position: path }),
      );
    expect((await item('1', { version: 1, result: 'MAYBE' })).status).toBe(400);
    expect((await item('abc', { version: 1, result: 'DONE' })).status).toBe(400);
    expect(await errorCode(await item('9', { version: 1, result: 'DONE' }))).toBe('NOT_FOUND');
    const answered = await item('1', { version: 1, result: 'DONE', valueNumber: 39 });
    expect(answered.status).toBe(200);
    const view = await data<{ taskVersion: number; counts: { done: number } }>(answered);
    expect(view.counts.done).toBe(1);
    const refused = await completeTask(
      request('POST', `/api/v1/tasks/${id}/complete`, { cookie: employee.cookie, body: { version: view.taskVersion } }),
      params({ id }),
    );
    expect(refused.status).toBe(422);
    expect(await errorCode(refused)).toBe('CHECKLIST_INCOMPLETE');

    const given = await listTasks(request('GET', `/api/v1/tasks?scope=given&tab=upcoming`, { cookie: director.cookie }));
    expect((await data<{ scope: string; items: { id: string }[] }>(given)).items.map((row) => row.id)).toContain(id);
    expect((await listTasks(request('GET', `/api/v1/tasks?scope=nobody`, { cookie: director.cookie }))).status).toBe(400);
  });
});

describe('recurring series', () => {
  const body = (overrides: Record<string, unknown> = {}) => ({
    unitId: unit,
    title: 'Kühlraum',
    assigneeUserId: employee.id,
    rule: { every: 1, unit: 'MONTH', monthDay: -1 },
    startsOn: dayFromToday(1),
    ...overrides,
  });

  it('made by who manages tasks, with its first occurrence; read, changed and ended', async () => {
    const refused = randomUUID();
    expect(
      (
        await putSeries(
          request('PUT', `/api/v1/task-series/${refused}`, { cookie: director.cookie, body: body() }),
          params({ id: refused }),
        )
      ).status,
    ).toBe(400);
    const notAllowed = newId();
    expect(
      await errorCode(
        await putSeries(
          request('PUT', `/api/v1/task-series/${notAllowed}`, { cookie: employee.cookie, body: body() }),
          params({ id: notAllowed }),
        ),
      ),
    ).toBe('PERMISSION_DENIED');
    const invalid = newId();
    const badRule = await putSeries(
      request('PUT', `/api/v1/task-series/${invalid}`, { cookie: director.cookie, body: body({ rule: { every: 0, unit: 'DAY' } }) }),
      params({ id: invalid }),
    );
    expect(badRule.status).toBe(400);

    const id = newId();
    const made = await putSeries(request('PUT', `/api/v1/task-series/${id}`, { cookie: director.cookie, body: body() }), params({ id }));
    expect(made.status).toBe(201);
    const series = await data<{ version: number; firstTaskId: string; active: boolean }>(made);
    expect(series.firstTaskId).toBeTruthy();
    expect((await getSeries(request('GET', `/api/v1/task-series/${id}`, { cookie: employee.cookie }), params({ id }))).status).toBe(200);
    const changed = await patchSeries(
      request('PATCH', `/api/v1/task-series/${id}`, { cookie: director.cookie, body: { version: series.version, title: 'Kühlraum neu' } }),
      params({ id }),
    );
    expect(changed.status).toBe(200);
    const next = await data<{ version: number }>(changed);
    const ended = await endSeries(
      request('POST', `/api/v1/task-series/${id}/end`, { cookie: director.cookie, body: { version: next.version } }),
      params({ id }),
    );
    expect(await data<{ active: boolean }>(ended)).toMatchObject({ active: false });
  });
});
