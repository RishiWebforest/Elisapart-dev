// Review 04, its probes as marked tests (decision 8 of the review, 30 Nov 2026). Each asserts the correct
// behaviour and is marked as an expected failure until its fix; a fix takes the mark off and changes
// nothing else in the test. Report: docs/reviews/2026-11-30-review-04-review-03-fixes-and-build-step-2.md.
// Probes: privacy requests, person export, audit export.
import { appendFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  buildViewAsContext,
  clearGrantCache,
  completeTask,
  createTask,
  disconnectDb,
  endRoleAssignment,
  enterDataRequest,
  exportContent,
  exportJob,
  newId,
  requestExport,
  requestMyData,
  requestPersonExport,
  reviewTask,
  withdrawMyRequest,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { deliverNotifications, ownerPool, runExports } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, system } from './helpers';

const out = (line: string) => {
  if (process.env.R4_OUT) appendFileSync(process.env.R4_OUT, `${line}\n`);
};
const pool = ownerPool();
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
const nameOf = async (id: string) =>
  (await system((tx) => tx.user.findUniqueOrThrow({ where: { id }, select: { displayName: true } }))).displayName;

let unit: string;
let admin: string;
let director: string;
let anna: string;
let ben: string;

beforeAll(async () => {
  unit = await createUnit('ZQG');
  admin = await createUser();
  await assignRole(admin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unit);
  anna = await createUser();
  await assignRole(anna, 'EMP', unit);
  ben = await createUser();
  await assignRole(ben, 'EMP', unit);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await pool.end();
  await disconnectDb();
});

describe('privacy probes', () => {
  // KNOWN-ISSUE: review 04, F-17 (probe P6); fixed in the fix round for review 04.
  it.fails('P6 a person withdraws a request the Super Admin entered', async () => {
    const id = newId();
    const entered = await enterDataRequest(await as(admin), ben, id, { receivedOn: dayFromToday(-1), reference: 'Brief vom Montag' });
    const result = await answer(withdrawMyRequest(await as(ben), id, (entered as { version: number }).version));
    // Control: the person's own portal request can be withdrawn.
    const own = newId();
    const mine = await requestMyData(await as(anna), own);
    const control = await answer(withdrawMyRequest(await as(anna), own, (mine as { version: number }).version));
    const obs = `entered.source=${(entered as { source?: string }).source} withdrawEntered=${result} control(own portal request)=${control}`;
    out(`P6 ${obs}`);
    expect(control, `control ${obs}`).toBe('ok');
    expect(result, `P6 ${obs}`).not.toBe('ok');
  });

  // KNOWN-ISSUE: review 04, F-15 (probe P7); fixed in the fix round for review 04.
  it.fails('P7 a finished person export downloaded after the Super Admin role is gone', async () => {
    const s2 = await createUser();
    await assignRole(s2, 'SA');
    await assignRole(s2, 'LA', unit);
    clearGrantCache();
    const jobId = newId();
    await requestPersonExport(await as(s2), ben, jobId, { parts: ['account'], tableFormat: 'CSV', reason: 'probe' } as never);
    await runExports();
    const before = await answer(exportContent(await as(s2), jobId));
    const saRow = await system((tx) => tx.roleAssignment.findFirstOrThrow({ where: { userId: s2, scopeType: 'GROUP_WIDE' } }));
    await endRoleAssignment(await as(admin), s2, saRow.id, { reason: 'probe' });
    clearGrantCache();
    const after = await answer(exportContent(await as(s2), jobId));
    const obs = `beforeEnd=${before} afterSuperAdminEnded=${after}`;
    out(`P7 ${obs}`);
    expect(before, `control ${obs}`).toBe('ok');
    expect(after, `P7 ${obs}`).not.toBe('ok');
  });

  // KNOWN-ISSUE: review 04, F-15 (probe P13); fixed in the fix round for review 04.
  it.fails('P13 view as another person and export files', async () => {
    const d2 = await createUser();
    await assignRole(d2, 'LA', unit);
    clearGrantCache();
    const made = await createTask(await as(d2), newId(), {
      unitId: unit,
      title: 'Probe P13',
      description: null,
      assigneeUserId: anna,
      dueOn: dayFromToday(3),
    });
    const job = await requestExport(await as(d2), newId(), { kind: 'audit', format: 'CSV', filters: { q: made.number } });
    await runExports();
    const ready = await exportJob(await as(d2), job.id);
    if (ready.state !== 'READY') throw new Error(`setup: ${ready.state}`);
    const view = await buildViewAsContext(await as(admin), { id: newId(), targetUserId: d2 });
    let obs: string;
    try {
      const content = await exportContent(view, job.id);
      obs = `returned file ${content.fileName} (${content.bytes.length} bytes, ${content.contentType})`;
    } catch (e) {
      obs = `refused: ${code(e)}`;
    }
    out(`P13 ${obs}`);
    expect(obs.startsWith('refused'), `P13 ${obs}`).toBe(true);
  });

  // KNOWN-ISSUE: review 04, F-07 (probe P14); fixed in the fix round for review 04.
  it.fails('P14 the messages part of a person export', async () => {
    const tag = newId().slice(-6);
    const made = await createTask(await as(director), newId(), {
      unitId: unit,
      title: `P14 Aufgabe ${tag}`,
      description: null,
      assigneeUserId: anna,
      dueOn: dayFromToday(3),
      reviewRequired: true,
    });
    const handed = await completeTask(await as(anna), made.id, { version: made.version });
    const comment = `Direktor sagt ${tag}`;
    await reviewTask(await as(director), made.id, { version: handed.version, decision: 'RETURN', comment });
    await deliverNotifications();
    const jobId = newId();
    await requestPersonExport(await as(admin), anna, jobId, { parts: ['messages'], tableFormat: 'CSV', reason: 'probe' } as never);
    await runExports();
    const content = await exportContent(await as(admin), jobId);
    const files = unzipSync(new Uint8Array(content.bytes));
    const tables = Object.entries(files)
      .filter(([path]) => path.endsWith('.csv'))
      .map(([path, bytes]) => [path, strFromU8(bytes)] as const);
    const dName = await nameOf(director);
    const offending = tables.flatMap(([path, text]) =>
      text
        .split('\n')
        .filter((line) => line.includes(dName) || line.includes(comment))
        .map((line) => `${path}: ${line}`),
    );
    const obs = `tables=${tables.map(([p]) => p).join(',')} offending=${JSON.stringify(offending)}`;
    out(`P14 ${obs}`);
    expect(
      tables.some(([, t]) => t.includes(`P14 Aufgabe ${tag}`) || t.split('\n').length > 1),
      `control: messages exported ${obs}`,
    ).toBe(true);
    expect(offending, `P14 ${obs}`).toEqual([]);
  });

  it('P20 requestMyData with the id of another person’s request', async () => {
    const id = newId();
    await requestMyData(await as(ben), id);
    const result = await answer(requestMyData(await as(anna), id));
    out(`P20 result=${result}`);
    expect(result, `P20 result=${result}`).toBe('NOT_FOUND');
  });

  // KNOWN-ISSUE: review 04, F-16 (probe P22); fixed in the fix round for review 04.
  it.fails('P22 the audit export as CSV with a value starting with =', async () => {
    const made = await createTask(await as(director), newId(), {
      unitId: unit,
      title: '=1+1',
      description: null,
      assigneeUserId: anna,
      dueOn: dayFromToday(3),
    });
    const job = await requestExport(await as(admin), newId(), { kind: 'audit', format: 'CSV', filters: { q: made.number } });
    await runExports();
    const text = (await exportContent(await as(admin), job.id)).bytes.toString('utf8');
    const cells = text
      .split(/\r?\n/)
      .flatMap((line) => line.split(/[;,]/))
      .map((cell) => cell.replace(/^"|"$/g, ''));
    const bad = cells.filter((cell) => /^[=+\-@]/.test(cell) && cell.includes('1+1'));
    const obs = `rowsTotal=${job.rowsTotal} cells with title=${JSON.stringify(cells.filter((c) => c.includes('1+1')))} firstLines=${JSON.stringify(text.split(/\r?\n/).slice(0, 3))}`;
    out(`P22 ${obs}`);
    expect(
      cells.some((c) => c.includes('1+1')),
      `control: title in export ${obs}`,
    ).toBe(true);
    expect(bad, `P22 ${obs}`).toEqual([]);
  });
});
