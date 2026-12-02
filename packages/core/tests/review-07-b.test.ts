// Review 07, probes of file B (docs/reviews/2026-12-02-review-07-review-06-fixes.md, appendix): each probe
// states the correct behaviour and is marked as an expected failure until its fix (review 07 decision 10).
// P-W1, P-W2, P-N1 to P-N3. Each prints one observation line (PROBE_LOG=1) and checks a control first
// ("control ..."), so a failed set-up is not mistaken for the defect.
import { createHash } from 'node:crypto';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  announceUpload,
  askToConfirm,
  auditEntry,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createPersonnelDocument,
  createTask,
  deactivateAccount,
  disconnectDb,
  exportContent,
  extendRepresentation,
  fileDetail,
  grantRight,
  newId,
  requestPersonExport,
  runExport,
  setUnitDepartment,
  startRepresentation,
  takeOverTask,
  updateFile,
  uploadContent,
  type AnnounceInput,
  type CreateEmployeeInput,
} from '../src';
import { endRepresentation, runRepresentationTick } from '../src/modules/hr/representation.service';
import { stopSenderBoss } from '../src/platform/jobs';
import { deliverNotifications, ownerPool, ownerQuery, scanUploads } from '../src/testing';
import { assignRole, atTheSameMoment, createUnit, createUser, dayFromToday, functionValues, system } from './helpers';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => {
  if (error instanceof AppError) {
    const details = error.details?.map((d) => `${d.field}.${d.code}`).join(',');
    return details ? `${error.code}:${details}` : error.code;
  }
  const e = error as { name?: string; code?: string; message?: string };
  const db = e.message?.match(/Code: `(\w+)`. Message: `([^`]*)`/);
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : (e.message ?? String(error)).slice(0, 200)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
/** A database error (the brief): anything that is not an AppError, and the codes 40P01 and 40001. */
const isDbError = (line: string) => line.startsWith('non-app-error') || /40P01|40001|deadlock/i.test(line);
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const pdf = (seed: string) => Buffer.from(`%PDF-1.7\n% ${seed} ${newId()}\n%%EOF\n`);
const fresh = { stepUpAt: new Date() };
const tag = Date.now().toString(36).slice(-5);
const day = dayFromToday;

let unitA: string; // ZUM
let depA: string;
let functionId: string;
let superAdmin: string;
const types: Record<string, string> = {};
let counter = 0;
const sa = () => as(superAdmin);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `ZU7B-${tag}-${(counter += 1)}`,
  firstName: 'Probe',
  lastName: `Sieben B ${counter}`,
  email: `zu7b-${newId()}@example.test`,
  phone: '+49 331 555 9701',
  entryDate: day(-200),
  unitId: unitA,
  unitDepartmentId: depA,
  functionValueId: functionId,
  ...overrides,
});
async function link(userId: string, employeeId: string) {
  await system((tx) => tx.user.update({ where: { id: userId }, data: { employeeId } }));
  clearGrantCache();
}
async function grant(userId: string, key: string, unitId: string) {
  await grantRight(await sa(), fresh, userId, newId(), {
    permissionKey: key,
    effect: 'GRANT',
    scopeType: 'UNIT',
    scopeUnitId: unitId,
    recordScope: 'ALL',
    validTo: day(20),
    reason: 'Review 07 probe',
  });
  clearGrantCache();
}
async function employeeWithAccount(roles: [string, string][]) {
  const made = await createEmployee(await sa(), newId(), person());
  const userId = await createUser();
  for (const [role, unitId] of roles) await assignRole(userId, role, unitId);
  await link(userId, made.id);
  return { id: made.id, userId };
}
const repRow = (id: string) =>
  system((tx) => tx.representation.findUnique({ where: { id }, select: { status: true, endReason: true, version: true, endsAt: true } }));
async function represent(employeeId: string, substituteUserId: string, ms: number) {
  const id = newId();
  const result = await answer(
    startRepresentation(await sa(), id, {
      employeeId,
      substituteUserId,
      startsAt: new Date().toISOString(),
      endsAt: new Date(Date.now() + ms).toISOString(),
    }),
  );
  clearGrantCache();
  return { id, result };
}
async function endIfRunning(id: string) {
  const row = await repRow(id);
  if (row && (row.status === 'ACTIVE' || row.status === 'SCHEDULED'))
    await answer(endRepresentation(await sa(), id, { version: row.version }));
}
/** Ends every running representation of this file's hotel, so the hourly job's list is short. */
async function endAllRunning() {
  const rows = await system((tx) =>
    tx.representation.findMany({ where: { unitId: unitA, status: { in: ['ACTIVE', 'SCHEDULED'] } }, select: { id: true } }),
  );
  for (const row of rows) await endIfRunning(row.id);
}
async function put(userId: string, target: AnnounceInput['target'], bytes: Buffer, fileName: string, extra: Partial<AnnounceInput> = {}) {
  const ctx = await as(userId);
  const id = newId();
  const announced = await announceUpload(ctx, id, {
    fileName,
    sizeBytes: bytes.length,
    sha256: sha(bytes),
    target,
    onDuplicate: 'new',
    ...extra,
  });
  if (announced.status !== 'ready') throw new Error(`setup: upload ${fileName} answered ${announced.status}`);
  return uploadContent(ctx, id, bytes);
}
async function documentFor(employeeId: string, typeId: string, visibility: 'INTERNAL' | 'EMPLOYEE_VISIBLE', name: string) {
  const id = newId();
  await createPersonnelDocument(await sa(), employeeId, id, { documentTypeId: typeId, visibility });
  const file = await put(superAdmin, { recordType: 'PersonnelDocument', recordId: id, purpose: 'file' }, pdf(name), name, {
    documentTypeId: typeId,
  });
  await scanUploads();
  return { id, fileId: file.id };
}
async function newVersion(fileId: string, name: string) {
  const ctx = await sa();
  const bytes = pdf(name);
  const id = newId();
  const announced = await announceUpload(ctx, id, {
    fileName: name,
    sizeBytes: bytes.length,
    sha256: sha(bytes),
    target: { fileId },
    onDuplicate: 'new',
  });
  if (announced.status !== 'ready') return `announce ${announced.status}`;
  const result = await answer(uploadContent(ctx, id, bytes));
  await scanUploads();
  return result;
}
async function accessRows(userId: string, ids: string[]) {
  const rows = await ownerQuery<{ n: number }>(
    pool,
    `SELECT count(*)::int AS n FROM audit.sensitive_access WHERE user_id = $1 AND entity_id = ANY($2::uuid[])`,
    [userId, ids],
  );
  return rows[0]?.n ?? 0;
}

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('ZUM');
  const central = await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } }));
  if (!central) await createUnit('ZUX', 'CENTRAL');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  clearGrantCache();
  const made = await createDepartment(await sa(), newId(), { code: `V${tag}`.toUpperCase().slice(0, 10), name: `Abteilung V ${tag}` });
  depA = (await setUnitDepartment(await sa(), unitA, made.id, true)).inUnit?.unitDepartmentId as string;
  const rows = await system((tx) =>
    tx.masterValue.findMany({
      where: { listKey: 'document-type', unitId: null, documentType: { personnel: true } },
      select: { id: true, code: true },
    }),
  );
  for (const row of rows) types[row.code] = row.id;
  if (!types.abmahnung || !types['personalunterlage-sonstige']) throw new Error('setup: personnel types missing');
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

// ── P-W1 ─────────────────────────────────────────────────────────────────

describe('P-W1 the hourly job closing a representation against an end by hand', () => {
  /**
   * One round: a running representation with a task taken over; the hourly job (with `now` after the
   * representation's end, unless `jobCloses` is false) and the second call meet at the representation row,
   * held by a holder: the job waits for the row; the second call takes the substitute's account and then
   * waits for the row.
   */
  const round = async (second: 'end' | 'deactivate', jobCloses: boolean) => {
    await endAllRunning();
    const p = await employeeWithAccount([['EMP', unitA]]);
    const s = await createUser();
    await assignRole(s, 'EMP', unitA);
    clearGrantCache();
    const span = jobCloses ? 86_400_000 : 30 * 86_400_000;
    const r = await represent(p.id, s, span);
    if (r.result !== 'ok') throw new Error(`setup: representation ${r.result}`);
    const task = await createTask(await sa(), newId(), {
      unitId: unitA,
      title: `P-W1 ${tag}`,
      description: null,
      assigneeUserId: p.userId,
      dueOn: day(3),
    });
    const take = await answer(takeOverTask(await as(s), r.id, task.id));
    if (take !== 'ok') throw new Error(`setup: takeOver ${take}`);
    const version = (await repRow(r.id))?.version ?? 0;
    const tickAt = jobCloses ? new Date(Date.now() + 2 * 86_400_000) : new Date();
    const ctx = await sa();
    let results: string[];
    try {
      results = await atTheSameMoment(
        (tx) => tx.$queryRawUnsafe(`SELECT 1 AS locked FROM representations WHERE id = $1::uuid FOR UPDATE`, r.id),
        [
          () =>
            runRepresentationTick(tickAt).then(
              (t) => `tick ended=${t.ended} failed=${t.representationsFailed}`,
              (error: unknown) => `tick threw ${code(error)}`,
            ),
          () =>
            second === 'end'
              ? answer(endRepresentation(ctx, r.id, { version })).then((x) => `end ${x}`)
              : answer(deactivateAccount(ctx, s, { reason: 'Review 07 probe' })).then((x) => `deactivate ${x}`),
        ],
      );
    } catch (error) {
      results = [`helper: ${String(error).slice(0, 80)}`];
    }
    const row = await repRow(r.id);
    const summaries = await system((tx) => tx.returnSummary.count({ where: { representationIds: { has: r.id } } }));
    const failed = results.some((x) => /failed=[1-9]/.test(x));
    const db = results.some((x) => isDbError(x)) || failed;
    await endIfRunning(r.id);
    return { line: `${results.join(' + ')} status=${row?.status}(${row?.endReason}) summaries=${summaries}`, db, row, summaries, results };
  };
  const rounds = async (second: 'end' | 'deactivate') => {
    const lines: string[] = [];
    let dbRounds = 0;
    let bad = 0;
    let helper = 0;
    let n = 0;
    for (; n < 12; n += 1) {
      const result = await round(second, true);
      lines.push(result.line);
      if (result.results.some((x) => x.startsWith('helper'))) helper += 1;
      if (result.row?.status !== 'ENDED' || result.summaries > 1) bad += 1;
      if (result.db) {
        dbRounds += 1;
        n += 1;
        break;
      }
    }
    return { lines, dbRounds, bad, helper, n };
  };
  // KNOWN-ISSUE: review 07, F-04 (P-W1)
  it.fails(
    'P-W1 runRepresentationTick(after the end) and endRepresentation, up to 12 rounds; also deactivateAccount(substitute)',
    async () => {
      const control = await round('end', false);
      const byHand = await rounds('end');
      const byDeactivation = await rounds('deactivate');
      const obs = `control (end in the future, the job leaves it): ${control.line} | job + end by hand: rounds=${byHand.n} roundsWithDbError=${byHand.dbRounds} notEndedOrTwoSummaries=${byHand.bad} outcomes=${JSON.stringify([...new Set(byHand.lines)])} | job + deactivateAccount(substitute): rounds=${byDeactivation.n} roundsWithDbError=${byDeactivation.dbRounds} notEndedOrTwoSummaries=${byDeactivation.bad} outcomes=${JSON.stringify([...new Set(byDeactivation.lines)])}`;
      out(`P-W1 ${obs}`);
      expect(
        !control.db && control.row?.status === 'ENDED' && control.summaries === 1 && byHand.helper === 0 && byDeactivation.helper === 0,
        `control ${obs}`,
      ).toBe(true);
      expect({ hand: byHand.dbRounds, deactivate: byDeactivation.dbRounds, bad: byHand.bad + byDeactivation.bad }, `P-W1 ${obs}`).toEqual({
        hand: 0,
        deactivate: 0,
        bad: 0,
      });
    },
  );
});

// ── P-W2 ─────────────────────────────────────────────────────────────────

describe('P-W2 "End" checks the version before it locks', () => {
  // KNOWN-ISSUE: review 07, F-10 (P-W2)
  it.fails('P-W2 extendRepresentation(v) and endRepresentation(v) wait on the substitute; the end comes second', async () => {
    await endAllRunning();
    // Control: extend, then end with the old version, one after the other.
    const pc = await employeeWithAccount([['EMP', unitA]]);
    const sc = await createUser();
    await assignRole(sc, 'EMP', unitA);
    clearGrantCache();
    const rc = await represent(pc.id, sc, 30 * 86_400_000);
    const vc = (await repRow(rc.id))?.version ?? 0;
    const longer = () => new Date(Date.now() + 40 * 86_400_000).toISOString();
    const cExtend = await answer(extendRepresentation(await sa(), rc.id, { version: vc, endsAt: longer() }));
    const cEnd = await answer(endRepresentation(await sa(), rc.id, { version: vc }));
    const control = `start=${rc.result} extend=${cExtend} end(old version)=${cEnd} status=${(await repRow(rc.id))?.status}`;
    await endIfRunning(rc.id);

    // Probe.
    const p = await employeeWithAccount([['EMP', unitA]]);
    const s = await createUser();
    await assignRole(s, 'EMP', unitA);
    clearGrantCache();
    const r = await represent(p.id, s, 30 * 86_400_000);
    const before = await repRow(r.id);
    const v = before?.version ?? 0;
    const newEnd = longer();
    const ctx = await sa();
    let results: string[];
    try {
      results = await atTheSameMoment(
        (tx) => tx.$queryRawUnsafe(`SELECT 1 AS locked FROM users WHERE id = $1::uuid FOR UPDATE`, s),
        [
          () => answer(extendRepresentation(ctx, r.id, { version: v, endsAt: newEnd })).then((x) => `extend ${x}`),
          () => answer(endRepresentation(ctx, r.id, { version: v })).then((x) => `end ${x}`),
        ],
      );
    } catch (error) {
      results = [`helper: ${String(error).slice(0, 80)}`];
    }
    const after = await repRow(r.id);
    const endAnswer = results.find((x) => x.startsWith('end ')) ?? 'none';
    const obs = `control (one after the other): ${control} | probe: start=${r.result} v=${v} ${results.join(' + ')} | after: status=${after?.status}(${after?.endReason}) endsAt=${after?.endsAt?.toISOString()} (asked ${newEnd}, before ${before?.endsAt?.toISOString()})`;
    out(`P-W2 ${obs}`);
    await endIfRunning(r.id);
    expect(
      rc.result === 'ok' &&
        cExtend === 'ok' &&
        cEnd.startsWith('VERSION_CONFLICT') &&
        r.result === 'ok' &&
        results.length === 2 &&
        results[0] === 'extend ok',
      `control ${obs}`,
    ).toBe(true);
    expect({ end: endAnswer, status: after?.status, endsAt: after?.endsAt?.toISOString() }, `P-W2 ${obs}`).toEqual({
      end: 'end VERSION_CONFLICT',
      status: 'ACTIVE',
      endsAt: newEnd,
    });
  });
});

// ── P-N1 ─────────────────────────────────────────────────────────────────

describe('P-N1 a new version of a warning marked for the person', () => {
  const run = async (typeId: string, label: string) => {
    const e = await employeeWithAccount([['EMP', unitA]]);
    const doc = await documentFor(e.id, typeId, 'EMPLOYEE_VISIBLE', `${label}-${tag}-${counter}.pdf`);
    const asked = await answer(askToConfirm(await sa(), doc.fileId, { userIds: [e.userId] }));
    const jobsBefore = await ownerQuery<{ event: string }>(
      pool,
      `SELECT data->>'event' AS event FROM pgboss.job WHERE name = 'notifications.fanout' AND data::text LIKE '%' || $1 || '%'`,
      [doc.fileId],
    );
    const v2 = await newVersion(doc.fileId, `${label}-${tag}-${counter}-v2.pdf`);
    const fileVersion = (await system((tx) => tx.file.findUniqueOrThrow({ where: { id: doc.fileId }, select: { version: true } }))).version;
    const rows = await system((tx) =>
      tx.acknowledgment.findMany({
        where: { entityType: 'File', entityId: doc.fileId, userId: e.userId },
        select: { entityVersion: true, status: true },
        orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }],
      }),
    );
    const jobsAfter = await ownerQuery<{ event: string }>(
      pool,
      `SELECT data->>'event' AS event FROM pgboss.job WHERE name = 'notifications.fanout' AND data::text LIKE '%' || $1 || '%'`,
      [doc.fileId],
    );
    const newEvents = jobsAfter.map((j) => j.event).slice(jobsBefore.length);
    const pendingNew = rows.filter((row) => row.status === 'PENDING' && row.entityVersion === fileVersion).length;
    return {
      asked,
      v2,
      fileVersion,
      pendingNew,
      // Someone who manages the file told to ask again: a message after the upload other than the person's own request.
      toldOthers: newEvents.filter((ev) => ev !== 'acknowledgments.requested').length,
      line: `asked=${asked} newVersion=${v2} file version=${fileVersion} requests=${rows.map((row) => `v${row.entityVersion}:${row.status}`).join(',')} messages after the upload=${JSON.stringify(newEvents)}`,
    };
  };
  // KNOWN-ISSUE: review 07, F-06 (P-N1)
  it.fails('P-N1 a DISCIPLINARY document marked EMPLOYEE_VISIBLE gets version 2', async () => {
    const c = await run(types['personalunterlage-sonstige'] as string, 'Sonstige');
    const p = await run(types.abmahnung as string, 'Abmahnung');
    const obs = `control (NORMAL, visible): ${c.line} | probe (DISCIPLINARY, visible): ${p.line}`;
    out(`P-N1 ${obs}`);
    expect(c.asked === 'ok' && c.v2 === 'ok' && c.pendingNew === 1 && p.asked === 'ok' && p.v2 === 'ok', `control ${obs}`).toBe(true);
    expect(p.pendingNew > 0 || p.toldOthers > 0, `P-N1 ${obs}`).toBe(true);
  });
});

// ── P-N2 ─────────────────────────────────────────────────────────────────

describe("P-N2 the person's export, messages part", () => {
  // KNOWN-ISSUE: review 07, F-14 (P-N2)
  it.fails("P-N2 the export's messages do not name another person's personnel document", async () => {
    const employee = await createEmployee(await sa(), newId(), person());
    const docTitle = `Fremdakte-${tag}`;
    const doc = await documentFor(employee.id, types['personalunterlage-sonstige'] as string, 'EMPLOYEE_VISIBLE', `${docTitle}.pdf`);
    const colleague = await employeeWithAccount([['LA', unitA]]);
    const taskTitle = `Aufgabendatei-${tag}`;
    const task = await createTask(await sa(), newId(), {
      unitId: unitA,
      title: `P-N2 ${tag}`,
      description: null,
      assigneeUserId: colleague.userId,
      dueOn: day(3),
    });
    const taskFile = await put(
      superAdmin,
      { recordType: 'Task', recordId: task.id, purpose: 'attachment' },
      pdf(taskTitle),
      `${taskTitle}.pdf`,
    );
    await scanUploads();
    const askTask = await answer(askToConfirm(await sa(), taskFile.id, { userIds: [colleague.userId] }));
    const askDoc = await answer(askToConfirm(await sa(), doc.fileId, { userIds: [colleague.userId] }));
    await deliverNotifications();
    const notes = await system((tx) =>
      tx.notification.findMany({ where: { recipientUserId: colleague.userId }, select: { eventTypeKey: true, entityId: true } }),
    );
    const exportId = newId();
    const requested = await answer(
      requestPersonExport(await sa(), colleague.userId, exportId, { parts: ['messages'], tableFormat: 'CSV', reason: 'Auskunft' }),
    );
    await runExport({ jobId: exportId });
    const files = unzipSync(new Uint8Array((await exportContent(await sa(), exportId)).bytes));
    const all = Object.values(files)
      .map((bytes) => strFromU8(bytes))
      .join('\n');
    const lineWith = (text: string) =>
      all
        .split('\n')
        .find((l) => l.includes(text))
        ?.slice(0, 140) ?? 'absent';
    const obs = `askToConfirm task file=${askTask} personnel document=${askDoc} messages to the colleague=${notes.map((n) => `${n.eventTypeKey}:${n.entityId === doc.fileId ? 'doc' : n.entityId === taskFile.id ? 'taskfile' : 'other'}`).join(',')} export=${requested} files=${Object.keys(files).join(',')} | control task file title: ${JSON.stringify(lineWith(taskTitle))} | other person's document title: ${JSON.stringify(lineWith(docTitle))}`;
    out(`P-N2 ${obs}`);
    expect(askTask === 'ok' && askDoc === 'ok' && requested === 'ok' && all.includes(taskTitle), `control ${obs}`).toBe(true);
    expect(all.includes(docTitle), `P-N2 ${obs}`).toBe(false);
  });
});

// ── P-N3 ─────────────────────────────────────────────────────────────────

describe('P-N3 opening an audit entry writes an "opened" line', () => {
  // KNOWN-ISSUE: review 07, F-14 (P-N3)
  it.fails("P-N3 auditEntry for the title change of an internal document's file", async () => {
    const employee = await createEmployee(await sa(), newId(), person());
    const doc = await documentFor(employee.id, types['personalunterlage-sonstige'] as string, 'INTERNAL', `Intern-${tag}-n3.pdf`);
    const fileRow = await system((tx) => tx.file.findUniqueOrThrow({ where: { id: doc.fileId }, select: { version: true } }));
    const retitle = await answer(updateFile(await sa(), doc.fileId, { version: fileRow.version, title: `Neuer Titel ${tag}` }));
    const reader = await createUser();
    await assignRole(reader, 'LA', unitA);
    clearGrantCache();
    await grant(reader, 'hr.personnel_file_internal_view', unitA);
    const [entry] = await ownerQuery<{ id: string; root_type: string | null }>(
      pool,
      `SELECT id, root_entity_type AS root_type FROM audit.entries WHERE entity_type = 'File' AND entity_id = $1 AND changes::text LIKE '%title%' ORDER BY occurred_at DESC LIMIT 1`,
      [doc.fileId],
    ).catch(async () =>
      ownerQuery<{ id: string; root_type: string | null }>(
        pool,
        `SELECT id, NULL AS root_type FROM audit.entries WHERE entity_type = 'File' AND entity_id = $1 AND changes::text LIKE '%title%' ORDER BY occurred_at DESC LIMIT 1`,
        [doc.fileId],
      ),
    );
    if (!entry) throw new Error(`setup: no title entry (retitle ${retitle})`);
    const ids = [doc.id, doc.fileId];
    const before = await accessRows(reader, ids);
    const opened = await auditEntry(await as(reader), entry.id).then(
      (e) => `ok root=${e.rootType} openHref=${e.openHref ?? 'null'}`,
      (error: unknown) => code(error),
    );
    const probeDelta = (await accessRows(reader, ids)) - before;
    const mid = await accessRows(reader, ids);
    const detail = await answer(fileDetail(await as(reader), doc.fileId));
    const controlDelta = (await accessRows(reader, ids)) - mid;
    const obs = `retitle=${retitle} entry root=${entry.root_type} | control fileDetail=${detail} access-log rows +${controlDelta} | auditEntry=${opened} access-log rows +${probeDelta}`;
    out(`P-N3 ${obs}`);
    expect(retitle === 'ok' && detail === 'ok' && controlDelta === 1 && opened.startsWith('ok'), `control ${obs}`).toBe(true);
    expect(probeDelta, `P-N3 ${obs}`).toBe(0);
  });
});
