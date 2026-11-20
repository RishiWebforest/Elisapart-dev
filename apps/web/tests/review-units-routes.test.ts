// Review of the units module (20 Nov 2026), through the route handlers: finding U4 (writes on another
// hotel), the route side of U1c (a database error answered as 500), and permissions, validation,
// retries and another hotel's data for every units route. A test marked `it.fails` asserts the
// correct behaviour and fails today because of the defect named in the line above it.
import { approveGoLive, buildAuthContext, disconnectDb, endParallelRuns, newId, setModuleRowStage } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword, system } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as postGoLive } from '../app/api/v1/admin/units/[id]/go-live/route';
import { PATCH as patchRow } from '../app/api/v1/admin/units/[id]/modules/[row]/route';
import { POST as postEndRuns } from '../app/api/v1/admin/units/[id]/parallel-runs/end/route';
import { GET as getUnit, PATCH as patchUnit, PUT as putUnit } from '../app/api/v1/admin/units/[id]/route';
import { GET as listUnits } from '../app/api/v1/admin/units/route';
import { GET as getRollout } from '../app/api/v1/admin/rollout/route';
import { PUT as putSetting } from '../app/api/v1/admin/settings/[key]/route';
import { PUT as putActiveUnit } from '../app/api/v1/session/active-unit/route';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unitA: string;
let unitB: string;
let unitC: string;
let central: string;
let runOfB: string;
let adminId: string;
let admin: string;
let director: string;
let employee: string;

const request = (method: string, path: string, options: { body?: unknown; cookie?: string } = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      ...(options.cookie ? { cookie: options.cookie } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });

async function signIn(role: string, unit?: string) {
  const user = await createUserWithPassword(PASSWORD);
  await assignRole(user.id, role, unit);
  const response = await passwordSignIn(request('POST', '/api/v1/auth/password', { body: { email: user.email, password: PASSWORD } }));
  const cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { id: user.id, cookie };
}

const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
interface Answer {
  status: number;
  code: string | null;
  fields: string[];
  data: unknown;
}
async function answer(response: Response): Promise<Answer> {
  const json = (await response.json()) as { data?: unknown; error?: { code: string; details: { field?: string }[] } };
  return {
    status: response.status,
    code: json.error?.code ?? null,
    fields: (json.error?.details ?? []).map((d) => d.field ?? ''),
    data: json.data,
  };
}
const statusCode = (a: Answer) => ({ status: a.status, code: a.code });

// One call per route, as a given person, on a given unit.
const call = {
  list: (cookie: string) => listUnits(request('GET', '/api/v1/admin/units', { cookie })),
  rollout: (cookie: string) => getRollout(request('GET', '/api/v1/admin/rollout', { cookie })),
  get: (cookie: string, id: string) => getUnit(request('GET', `/api/v1/admin/units/${id}`, { cookie }), params({ id })),
  put: (cookie: string, id: string, body: unknown) =>
    putUnit(request('PUT', `/api/v1/admin/units/${id}`, { cookie, body }), params({ id })),
  patch: (cookie: string, id: string, body: unknown) =>
    patchUnit(request('PATCH', `/api/v1/admin/units/${id}`, { cookie, body }), params({ id })),
  row: (cookie: string, id: string, row: string, body: unknown) =>
    patchRow(request('PATCH', `/api/v1/admin/units/${id}/modules/${row}`, { cookie, body }), params({ id, row })),
  goLive: (cookie: string, id: string, body: unknown) =>
    postGoLive(request('POST', `/api/v1/admin/units/${id}/go-live`, { cookie, body }), params({ id })),
  endRuns: (cookie: string, id: string, body: unknown) =>
    postEndRuns(request('POST', `/api/v1/admin/units/${id}/parallel-runs/end`, { cookie, body }), params({ id })),
  setting: (cookie: string, body: unknown) =>
    putSetting(
      request('PUT', '/api/v1/admin/settings/absence.colleagueDisplay', { cookie, body }),
      params({ key: 'absence.colleagueDisplay' }),
    ),
  activeUnit: (cookie: string, unitId: string | null) =>
    putActiveUnit(request('PUT', '/api/v1/session/active-unit', { cookie, body: { unitId } })),
};

const unitVersion = async (id: string) => (await system((tx) => tx.unit.findUniqueOrThrow({ where: { id } }))).version;

beforeAll(async () => {
  unitA = await createUnit('LAA');
  unitB = await createUnit('LBB');
  unitC = await createUnit('LCC');
  const existingCentral = await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } }));
  central = existingCentral?.id ?? (await createUnit('LZC', 'CENTRAL'));
  ({ id: adminId, cookie: admin } = await signIn('SA'));
  ({ cookie: director } = await signIn('LA', unitA));
  ({ cookie: employee } = await signIn('EMP', unitA));
  // Hotel B has a parallel run waiting for its go-live.
  const sa = await buildAuthContext(adminId);
  await setModuleRowStage(sa, unitB, 'complaints', { from: 'OFF', to: 'TEST' });
  const b = await approveGoLive(sa, unitB, {
    rows: ['complaints'],
    effectiveDate: '2099-05-01',
    parallelRun: { legacySystem: 'Alt', plannedEndOn: '2099-05-31' },
  });
  runOfB = b.rows.find((r) => r.key === 'complaints')?.parallelRun?.runIds[0] ?? '';
  expect(runOfB).not.toBe('');
});

afterAll(async () => {
  // The go-live job works on every hotel in the shared test database: leave no approval of this
  // file's hotels (codes L…) waiting for another file's job run to pick up.
  await system(async (tx) => {
    const mine = await tx.unit.findMany({ where: { code: { startsWith: 'L' } }, select: { id: true } });
    await tx.unitModule.updateMany({
      where: { unitId: { in: mine.map((u) => u.id) }, stage: { not: 'PRODUCTION' }, currentGoLiveId: { not: null } },
      data: { currentGoLiveId: null },
    });
  });
  await stopSenderBoss();
  await disconnectDb();
});

// ── U4: writes on another hotel ──────────────────────────────────────────────

describe("U4: a hotel director of A writing to hotel B (AGENT.md §3: 404 when not in the actor's scope)", () => {
  // KNOWN-ISSUE: writes on another hotel answer 403 UNIT_OUT_OF_SCOPE instead of 404
  it.fails('PATCH /admin/units/B/modules/max answers 404 NOT_FOUND', async () => {
    expect(statusCode(await answer(await call.row(director, unitB, 'max', { from: 'OFF', to: 'TEST' })))).toEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
  });

  // KNOWN-ISSUE: writes on another hotel answer 403 UNIT_OUT_OF_SCOPE instead of 404
  it.fails('POST /admin/units/B/go-live answers 404 NOT_FOUND', async () => {
    expect(statusCode(await answer(await call.goLive(director, unitB, { rows: ['max'], effectiveDate: '2099-01-01' })))).toEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
  });

  // KNOWN-ISSUE: writes on another hotel answer 403 UNIT_OUT_OF_SCOPE instead of 404
  it.fails('POST /admin/units/B/parallel-runs/end answers 404 NOT_FOUND', async () => {
    expect(statusCode(await answer(await call.endRuns(director, unitB, { runIds: [runOfB], endedOn: '2099-05-10', reason: 'x' })))).toEqual(
      {
        status: 404,
        code: 'NOT_FOUND',
      },
    );
  });

  // KNOWN-ISSUE: writes on another hotel answer 403 UNIT_OUT_OF_SCOPE instead of 404
  it.fails('PUT /admin/settings/absence.colleagueDisplay with unitId B answers 404 NOT_FOUND', async () => {
    expect(statusCode(await answer(await call.setting(director, { unitId: unitB, value: 'ABSENT' })))).toEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
  });

  it('what the four writes answer today, and that hotel B and an unknown id answer the same (existence does not leak)', async () => {
    const unknown = newId();
    const pairs: [string, (id: string) => Promise<Response>][] = [
      ['row', (id) => call.row(director, id, 'max', { from: 'OFF', to: 'TEST' })],
      ['go-live', (id) => call.goLive(director, id, { rows: ['max'], effectiveDate: '2099-01-01' })],
      ['end runs', (id) => call.endRuns(director, id, { runIds: [runOfB], endedOn: '2099-05-10', reason: 'x' })],
      ['setting', (id) => call.setting(director, { unitId: id, value: 'ABSENT' })],
      ['patch unit', (id) => call.patch(director, id, { version: 1, name: 'x' })],
      ['get unit', (id) => call.get(director, id)],
    ];
    const seen: Record<string, unknown> = {};
    for (const [name, run] of pairs) {
      const b = statusCode(await answer(await run(unitB)));
      const u = statusCode(await answer(await run(unknown)));
      expect(u, name).toEqual(b);
      seen[name] = b;
    }
    expect(seen).toEqual({
      row: { status: 403, code: 'UNIT_OUT_OF_SCOPE' },
      'go-live': { status: 403, code: 'UNIT_OUT_OF_SCOPE' },
      'end runs': { status: 403, code: 'UNIT_OUT_OF_SCOPE' },
      setting: { status: 403, code: 'UNIT_OUT_OF_SCOPE' },
      'patch unit': { status: 404, code: 'NOT_FOUND' },
      'get unit': { status: 404, code: 'NOT_FOUND' },
    });
    // Hotel B's run is untouched.
    expect((await system((tx) => tx.moduleParallelRun.findUniqueOrThrow({ where: { id: runOfB } }))).endedOn).toBeNull();
  });

  // KNOWN-ISSUE: writes on an unknown unit id answer 403 UNIT_OUT_OF_SCOPE even for a Super Admin
  it.fails('a Super Admin writing to a unit id that does not exist gets 404 NOT_FOUND', async () => {
    const unknown = newId();
    expect(statusCode(await answer(await call.row(admin, unknown, 'max', { from: 'OFF', to: 'TEST' })))).toEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
    expect(statusCode(await answer(await call.setting(admin, { unitId: unknown, value: 'ABSENT' })))).toEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
  });
});

// ── U1c through the route ────────────────────────────────────────────────────

describe('U1c through the route', () => {
  // KNOWN-ISSUE: an ended run still blocks its dates in the database but the service check ignores it (500)
  it.fails('an approval whose run overlaps an ended run answers a 4xx error, not 500', async () => {
    const sa = await buildAuthContext(adminId);
    await setModuleRowStage(sa, unitC, 'complaints', { from: 'OFF', to: 'TEST' });
    await setModuleRowStage(sa, unitC, 'complaints', { from: 'TEST', to: 'PILOT' });
    const approved = await approveGoLive(sa, unitC, {
      rows: ['complaints'],
      effectiveDate: '2099-05-01',
      parallelRun: { legacySystem: 'Alt', plannedEndOn: '2099-05-31' },
    });
    const runIds = approved.rows.find((r) => r.key === 'complaints')?.parallelRun?.runIds ?? [];
    await setModuleRowStage(sa, unitC, 'complaints', { from: 'PILOT', to: 'TEST' });
    await endParallelRuns(sa, unitC, { runIds, endedOn: '2099-05-01', reason: 'Approval cancelled' });
    const result = await answer(
      await call.goLive(admin, unitC, {
        rows: ['complaints'],
        effectiveDate: '2099-04-20',
        parallelRun: { legacySystem: 'Alt', plannedEndOn: '2099-05-10' },
      }),
    );
    expect(result.status).toBeLessThan(500);
  });
});

// ── Permissions on every route ───────────────────────────────────────────────

describe('permissions', () => {
  it('signed out: 401', async () => {
    expect((await call.list('')).status).toBe(401);
    expect((await call.get('', unitA)).status).toBe(401);
  });

  it('an employee is refused on every route', async () => {
    const results = {
      list: statusCode(await answer(await call.list(employee))),
      rollout: statusCode(await answer(await call.rollout(employee))),
      get: statusCode(await answer(await call.get(employee, unitA))),
      put: statusCode(await answer(await call.put(employee, newId(), { code: 'LEE', name: 'x', shortName: 'x' }))),
      patch: statusCode(await answer(await call.patch(employee, unitA, { version: 1, name: 'x' }))),
      row: statusCode(await answer(await call.row(employee, unitA, 'max', { from: 'OFF', to: 'TEST' }))),
      goLive: statusCode(await answer(await call.goLive(employee, unitA, { rows: ['hr'], effectiveDate: '2099-01-01' }))),
      endRuns: statusCode(await answer(await call.endRuns(employee, unitA, { runIds: [runOfB], endedOn: '2099-05-10', reason: 'x' }))),
      setting: statusCode(await answer(await call.setting(employee, { unitId: unitA, value: 'ABSENT' }))),
    };
    for (const [name, r] of Object.entries(results)) expect(r, name).toEqual({ status: 403, code: 'PERMISSION_DENIED' });
  });

  it('a hotel director reads their hotel and sets its absence display, nothing else', async () => {
    const list = await answer(await call.list(director));
    expect(list.status).toBe(200);
    expect((list.data as { units: { id: string }[] }).units.map((u) => u.id)).toEqual([unitA]);
    const view = await answer(await call.rollout(director));
    expect((view.data as { units: { id: string }[] }).units.map((u) => u.id)).toEqual([unitA]);
    expect((view.data as { goLiveLog: { unitId: string }[] }).goLiveLog.every((e) => e.unitId === unitA)).toBe(true);
    expect((await call.get(director, unitA)).status).toBe(200);
    expect(statusCode(await answer(await call.get(director, unitB)))).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(statusCode(await answer(await call.get(director, central)))).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(statusCode(await answer(await call.put(director, newId(), { code: 'LDD', name: 'x', shortName: 'x' })))).toEqual({
      status: 403,
      code: 'PERMISSION_DENIED',
    });
    expect(statusCode(await answer(await call.patch(director, unitA, { version: await unitVersion(unitA), name: 'x' })))).toEqual({
      status: 403,
      code: 'PERMISSION_DENIED',
    });
    expect(statusCode(await answer(await call.patch(director, central, { version: 1, name: 'x' })))).toEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
    expect(statusCode(await answer(await call.row(director, unitA, 'max', { from: 'OFF', to: 'TEST' })))).toEqual({
      status: 403,
      code: 'PERMISSION_DENIED',
    });
    expect(statusCode(await answer(await call.goLive(director, unitA, { rows: ['hr'], effectiveDate: '2099-01-01' })))).toEqual({
      status: 403,
      code: 'PERMISSION_DENIED',
    });
    expect(statusCode(await answer(await call.endRuns(director, unitA, { runIds: [runOfB], endedOn: '2099-05-10', reason: 'x' })))).toEqual(
      {
        status: 403,
        code: 'PERMISSION_DENIED',
      },
    );
    expect((await call.setting(director, { unitId: unitA, value: 'ABSENT' })).status).toBe(200);
    expect(statusCode(await answer(await call.setting(director, { value: 'ABSENT' })))).toEqual({ status: 403, code: 'PERMISSION_DENIED' });
  });

  it('a Super Admin may use every route', async () => {
    expect((await call.list(admin)).status).toBe(200);
    expect((await call.rollout(admin)).status).toBe(200);
    expect((await call.get(admin, unitB)).status).toBe(200);
    expect((await call.get(admin, central)).status).toBe(200);
    expect((await call.patch(admin, central, { version: await unitVersion(central), shortName: 'Zentrale' })).status).toBe(200);
    expect((await call.row(admin, unitA, 'max', { from: 'OFF', to: 'TEST' })).status).toBe(200);
    expect((await call.goLive(admin, unitA, { rows: ['max'], effectiveDate: '2099-02-01' })).status).toBe(200);
    expect((await call.setting(admin, { unitId: unitB, value: 'ABSENT' })).status).toBe(200);
    expect((await call.setting(admin, { value: 'SICK' })).status).toBe(200);
    // A Super Admin ends hotel B's run, but not through hotel A's id.
    expect(statusCode(await answer(await call.endRuns(admin, unitA, { runIds: [runOfB], endedOn: '2099-05-10', reason: 'x' })))).toEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
    expect((await call.endRuns(admin, unitB, { runIds: [runOfB], endedOn: '2099-05-10', reason: 'Done' })).status).toBe(200);
    const ended = await answer(await call.endRuns(admin, unitB, { runIds: [runOfB], endedOn: '2099-05-11', reason: 'Again' }));
    expect(statusCode(ended)).toEqual({ status: 409, code: 'INVALID_STATE' });
  });

  it('the hotel switcher refuses a hotel outside the grants (documented 403 UNIT_OUT_OF_SCOPE), the same for an unknown id', async () => {
    expect((await call.activeUnit(director, unitA)).status).toBe(200);
    const other = statusCode(await answer(await call.activeUnit(director, unitB)));
    expect(other).toEqual({ status: 403, code: 'UNIT_OUT_OF_SCOPE' });
    expect(statusCode(await answer(await call.activeUnit(director, newId())))).toEqual(other);
    // "All Hotels" needs two hotels.
    expect(statusCode(await answer(await call.activeUnit(director, null)))).toEqual({ status: 403, code: 'UNIT_OUT_OF_SCOPE' });
    expect((await call.activeUnit(admin, unitB)).status).toBe(200);
  });
});

// ── Validation and retries ───────────────────────────────────────────────────

describe('validation', () => {
  it('creating: code, names', async () => {
    const bad: [unknown, string][] = [
      [{ code: 'WA', name: 'x', shortName: 'x' }, 'body.code'],
      [{ code: 'WAAA', name: 'x', shortName: 'x' }, 'body.code'],
      [{ code: 'wnn', name: 'x', shortName: 'x' }, 'body.code'],
      [{ code: 'waa', name: 'x', shortName: 'x' }, 'body.code'], // an existing code in lower case
      [{ code: 'W1N', name: 'x', shortName: 'x' }, 'body.code'],
      [{ code: 'LNN', name: '', shortName: 'x' }, 'body.name'],
      [{ code: 'LNN', name: '   ', shortName: 'x' }, 'body.name'],
      [{ code: 'LNN', name: 'x'.repeat(121), shortName: 'x' }, 'body.name'],
      [{ code: 'LNN', name: 'x', shortName: 'x'.repeat(41) }, 'body.shortName'],
      [{ code: 'LNN', name: 'x' }, 'body.shortName'],
    ];
    for (const [body, field] of bad) {
      const a = await answer(await call.put(admin, newId(), body));
      expect({ status: a.status, code: a.code, hasField: a.fields.includes(field) }, JSON.stringify(body).slice(0, 60)).toEqual({
        status: 400,
        code: 'VALIDATION_ERROR',
        hasField: true,
      });
    }
    expect(statusCode(await answer(await call.put(admin, 'not-a-uuid', { code: 'LNN', name: 'x', shortName: 'x' })))).toEqual({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
    expect(statusCode(await answer(await call.put(admin, newId(), { code: 'LAA', name: 'x', shortName: 'x' })))).toEqual({
      status: 409,
      code: 'UNIT_CODE_TAKEN',
    });
    // Boundaries that pass.
    expect((await call.put(admin, newId(), { code: 'LNM', name: 'x'.repeat(120), shortName: 'y'.repeat(40) })).status).toBe(201);
  });

  it('editing: colours, version, code', async () => {
    const v = await unitVersion(unitA);
    for (const colours of [
      { primary: 'red', accent: '#000000' },
      { primary: '#12345', accent: '#000000' },
      { primary: '#1234567', accent: '#000000' },
      { primary: '#GGGGGG', accent: '#000000' },
      { primary: '#123456' },
    ]) {
      expect(statusCode(await answer(await call.patch(admin, unitA, { version: v, colours }))), JSON.stringify(colours)).toEqual({
        status: 400,
        code: 'VALIDATION_ERROR',
      });
    }
    expect(statusCode(await answer(await call.patch(admin, unitA, { name: 'x' })))).toEqual({ status: 400, code: 'VALIDATION_ERROR' });
    expect(statusCode(await answer(await call.patch(admin, unitA, { version: v, name: '  ' })))).toEqual({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
    expect(statusCode(await answer(await call.patch(admin, unitA, { version: v, code: 'wab' })))).toEqual({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
    const ok = await answer(
      await call.patch(admin, unitA, { version: v, name: 'Test LAA neu', colours: { primary: '#abcdef', accent: '#ABCDEF' } }),
    );
    expect(ok.status).toBe(200);
    expect(statusCode(await answer(await call.patch(admin, unitA, { version: v, name: 'stale' })))).toEqual({
      status: 409,
      code: 'VERSION_CONFLICT',
    });
    expect(statusCode(await answer(await call.patch(admin, unitA, { version: v + 1, code: 'LBB' })))).toEqual({
      status: 409,
      code: 'UNIT_CODE_TAKEN',
    });
  });

  it('stages: reason, unknown row, unknown stage', async () => {
    await call.row(admin, unitA, 'media', { from: 'OFF', to: 'TEST' });
    expect(statusCode(await answer(await call.row(admin, unitA, 'media', { from: 'TEST', to: 'OFF' })))).toEqual({
      status: 422,
      code: 'REASON_REQUIRED',
    });
    const blank = await answer(await call.row(admin, unitA, 'media', { from: 'TEST', to: 'OFF', reason: '   ' }));
    expect({ ...statusCode(blank), field: blank.fields }).toEqual({ status: 400, code: 'VALIDATION_ERROR', field: ['body.reason'] });
    expect(statusCode(await answer(await call.row(admin, unitA, 'nonsense', { from: 'OFF', to: 'TEST' })))).toEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
    expect(statusCode(await answer(await call.row(admin, unitA, 'Max', { from: 'OFF', to: 'TEST' })))).toEqual({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
    expect(statusCode(await answer(await call.row(admin, unitA, 'media', { from: 'TEST', to: 'LIVE' })))).toEqual({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
    expect(statusCode(await answer(await call.row(admin, unitA, 'media', { from: 'TEST', to: 'PRODUCTION' })))).toEqual({
      status: 422,
      code: 'GO_LIVE_RECORD_REQUIRED',
    });
    expect(statusCode(await answer(await call.row(admin, unitA, 'hr', { from: 'PRODUCTION', to: 'OFF', reason: 'x' })))).toEqual({
      status: 422,
      code: 'MODULE_ALWAYS_ON',
    });
    expect(statusCode(await answer(await call.row(admin, unitA, 'media', { from: 'OFF', to: 'PILOT' })))).toEqual({
      status: 409,
      code: 'VERSION_CONFLICT',
    });
    expect((await call.row(admin, unitA, 'media', { from: 'TEST', to: 'OFF', reason: 'Not yet' })).status).toBe(200);
  });

  it('go-live: rows, dates, parallel run', async () => {
    await call.row(admin, unitA, 'reports', { from: 'OFF', to: 'TEST' });
    const go = (body: Record<string, unknown>) => call.goLive(admin, unitA, { rows: ['reports'], effectiveDate: '2099-03-01', ...body });
    expect(statusCode(await answer(await go({ rows: [] })))).toEqual({ status: 400, code: 'VALIDATION_ERROR' });
    expect(statusCode(await answer(await go({ rows: ['nonsense'] })))).toEqual({ status: 400, code: 'VALIDATION_ERROR' });
    expect(statusCode(await answer(await go({ effectiveDate: '2099-13-01' })))).toEqual({ status: 400, code: 'VALIDATION_ERROR' });
    expect(statusCode(await answer(await go({ effectiveDate: '2020-01-01' })))).toEqual({ status: 400, code: 'VALIDATION_ERROR' });
    expect(statusCode(await answer(await go({ parallelRun: { legacySystem: 'Alt', plannedEndOn: '2099-03-01' } })))).toEqual({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
    expect(statusCode(await answer(await go({ parallelRun: { legacySystem: ' ', plannedEndOn: '2099-03-02' } })))).toEqual({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
    expect((await go({ parallelRun: { legacySystem: 'Alt', plannedEndOn: '2099-03-02' } })).status).toBe(200);
    expect(statusCode(await answer(await go({})))).toEqual({ status: 409, code: 'INVALID_STATE' });
  });
});

describe('retries', () => {
  it('PUT create twice with the same id: one hotel, the same answer; different data returns the existing hotel', async () => {
    const id = newId();
    const first = await answer(await call.put(admin, id, { code: 'LRT', name: 'Test Retry', shortName: 'Retry' }));
    const second = await answer(await call.put(admin, id, { code: 'LRT', name: 'Test Retry', shortName: 'Retry' }));
    expect(first.status).toBe(201);
    expect(second.status).toBeLessThan(300);
    expect((second.data as { id: string }).id).toBe(id);
    const different = await answer(await call.put(admin, id, { code: 'LRU', name: 'Other', shortName: 'Other' }));
    expect(different.data).toMatchObject({ id, code: 'LRT', name: 'Test Retry' });
    expect(await system((tx) => tx.unit.count({ where: { code: { in: ['LRT', 'LRU'] } } }))).toBe(1);
  });

  // KNOWN-ISSUE: PUT create accepts any UUID, not only a client-made UUID v7 (AGENT.md §3)
  it.fails('PUT create refuses an id that is not a UUID v7', async () => {
    const v4 = crypto.randomUUID();
    expect(statusCode(await answer(await call.put(admin, v4, { code: 'LVF', name: 'Test v4', shortName: 'v4' })))).toEqual({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
  });
});
