// Review 05, probes of part E (docs/reviews/2026-12-01-review-05-review-04-fixes-and-build-steps-3-4.md, appendix):
// each probe states the correct behaviour and is marked as an expected failure until its fix (decision 12).
// Review 05, temporary probes E1 to E11 (not product tests): the rest of the fix round for review 04, and
// apartments and areas. Each asserts the CORRECT behaviour, so it fails when the suspected defect exists.
// Each prints one observation line (E-number prefix) and checks a control first ("control ..."), so a
// failed set-up is not mistaken for the defect.
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  announceUpload,
  answerDataRequest,
  buildAuthContext,
  cancelExport,
  clearGrantCache,
  completeTask,
  createDepartment,
  createLocation,
  createMasterValue,
  createTask,
  createTemplate,
  deactivateAccount,
  deactivateMasterValue,
  disconnectDb,
  enterDataRequest,
  exportContent,
  getChecklist,
  getLocation,
  getTask,
  newId,
  NOTIFICATION_SETTINGS,
  personDataExport,
  pickLocations,
  reactivateMasterValue,
  recordComments,
  recordHistoryPage,
  removeFromRecord,
  requestExport,
  requestPersonExport,
  savePushSubscription,
  setUnitDepartment,
  updateLocation,
  updateMasterValue,
  uploadContent,
  withdrawComment,
  writeComment,
} from '../src';
import { systemScope, withScope } from '../src/db/scope';
import { authTx, startSession } from '../src/modules/auth/session.service';
import { csvCell } from '../src/platform/csv';
import { stopSenderBoss } from '../src/platform/jobs';
import { getSetting } from '../src/platform/settings/settings.service';
import { ownerPool, ownerQuery, runExports } from '../src/testing';
import { assignRole, atTheSameMoment, createUnit, createUser, dayFromToday, system } from './helpers';

// The runner hides console output of tests that pass; the observation of a probe that passes must show too.
const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => {
  if (error instanceof AppError) {
    const detail = (error as { details?: Array<{ field?: string; code?: string }> }).details?.[0];
    return detail ? `${error.code}(${detail.field}:${detail.code})` : error.code;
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
const bare = (value: string) => value.replace(/\(.*$/, '');
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const tag = Date.now().toString(36).slice(-5);
const ROUNDS = 12;

let unitA: string; // ZVA: audit export, hotel A
let unitB: string; // ZVB: audit export, hotel B
let unitT: string; // ZVC: tasks and comments
let unitP: string; // ZVD: push
let unitM: string; // ZVE: master data
let unitL: string; // ZVF: locations
let unitO: string; // ZVG: another hotel (locations)
let unitQ: string; // ZVH: the picker
let superAdmin: string;
let superAdmin2: string;
const sa = () => as(superAdmin);

beforeAll(async () => {
  unitA = await createUnit('ZVA');
  unitB = await createUnit('ZVB');
  unitT = await createUnit('ZVC');
  unitP = await createUnit('ZVD');
  unitM = await createUnit('ZVE');
  unitL = await createUnit('ZVF');
  unitO = await createUnit('ZVG');
  unitQ = await createUnit('ZVH');
  const central = await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } }));
  if (!central) await createUnit('ZVZ', 'CENTRAL');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  superAdmin2 = await createUser();
  await assignRole(superAdmin2, 'SA');
  clearGrantCache();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

// ── E1 ───────────────────────────────────────────────────────────────────
// FR-B#1: requestPersonExport reads "is this id there?" before the asker's lock; same id twice at once.

describe('E1 a person export under the same id', () => {
  // KNOWN-ISSUE: review 05, F-25 (probe E1a); the fix takes this mark off.
  it.fails('E1a the same request twice at the same moment (12 rounds) answers the job twice', async () => {
    const subject = await createUser();
    const ctx = await sa();
    const input = { parts: ['account'], tableFormat: 'CSV', reason: 'Review 05 probe' };
    // Control: the same id again, one after the other, answers the job.
    const controlId = newId();
    const first = await answer(requestPersonExport(ctx, subject, controlId, input));
    const again = await answer(requestPersonExport(ctx, subject, controlId, input));
    const controlCancel = await answer(cancelExport(ctx, controlId));
    if (controlCancel !== 'ok') throw new Error(`setup: cancel of the control export answered ${controlCancel}`);
    // Control: the X-19 fix of requestExport (the audit export) under the same hold answers ok twice.
    const auditor = await createUser();
    await assignRole(auditor, 'LA', unitA);
    clearGrantCache();
    const auditCtx = await as(auditor);
    const auditRounds: string[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const id = newId();
      const answers = await atTheSameMoment(
        (tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('export:' || ${auditor}))`,
        [
          () => answer(requestExport(auditCtx, id, { kind: 'audit', format: 'CSV', filters: {} })),
          () => answer(requestExport(auditCtx, id, { kind: 'audit', format: 'CSV', filters: {} })),
        ],
      );
      auditRounds.push(answers.join('+'));
      const cancelled = await answer(cancelExport(auditCtx, id));
      if (cancelled !== 'ok') throw new Error(`setup: cancel of the audit control in round ${round} answered ${cancelled}`);
    }
    const auditBad = auditRounds.filter((r) => r !== 'ok+ok');
    const rounds: string[] = [];
    const counts: number[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const id = newId();
      const answers = await atTheSameMoment(
        (tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('export:' || ${superAdmin}))`,
        [() => answer(requestPersonExport(ctx, subject, id, input)), () => answer(requestPersonExport(ctx, subject, id, input))],
      );
      rounds.push(answers.join('+'));
      const n = await ownerQuery<{ n: string }>(pool, 'SELECT count(*) AS n FROM export_jobs WHERE id = $1', [id]);
      counts.push(Number(n[0]?.n));
      const cancelled = await answer(cancelExport(await sa(), id));
      if (cancelled !== 'ok') throw new Error(`setup: cancel in round ${round} answered ${cancelled}`);
    }
    const bad = rounds.filter((r) => r !== 'ok+ok');
    const obs = `control(same id one after the other)=${first},${again} control(requestExport under the same hold, ${ROUNDS} rounds)=${auditBad.length === 0 ? 'ok+ok every round' : JSON.stringify(auditRounds)} rounds=${JSON.stringify(rounds)} rowsPerId=${JSON.stringify(counts)} roundsNotOkOk=${bad.length}/${ROUNDS}`;
    out(`E1a ${obs}`);
    expect(first === 'ok' && again === 'ok' && auditBad.length === 0, `control ${obs}`).toBe(true);
    expect(bad, `E1a ${obs}`).toEqual([]);
  });

  // KNOWN-ISSUE: review 05, F-25 (probe E1b); the fix takes this mark off.

  it.fails('E1b the id of another Super Admin’s person export answers NOT_FOUND', async () => {
    const subject = await createUser();
    const input = { parts: ['account'], tableFormat: 'CSV', reason: 'Review 05 probe' };
    const foreign = newId();
    const made = await answer(requestPersonExport(await as(superAdmin2), subject, foreign, input));
    if (made !== 'ok') throw new Error(`setup: the second Super Admin's export answered ${made}`);
    // Control: a fresh id for the first Super Admin is accepted.
    const own = newId();
    const control = await answer(requestPersonExport(await sa(), subject, own, input));
    await answer(cancelExport(await sa(), own));
    const result = await answer(requestPersonExport(await sa(), subject, foreign, input));
    const rows = await ownerQuery<{ n: string; requested_by_id: string }>(
      pool,
      'SELECT count(*) AS n, min(requested_by_id::text) AS requested_by_id FROM export_jobs WHERE id = $1',
      [foreign],
    );
    await answer(cancelExport(await as(superAdmin2), foreign));
    const obs = `control(fresh id)=${control} sameIdAsOtherSuperAdmin=${result} rows=${rows[0]?.n} rowStillOfOther=${rows[0]?.requested_by_id === superAdmin2}`;
    out(`E1b ${obs}`);
    expect(control, `control ${obs}`).toBe('ok');
    expect(bare(result), `E1b ${obs}`).toBe('NOT_FOUND');
  });
});

// ── E2, E3: tasks ────────────────────────────────────────────────────────

let pictures = 0;
async function attach(userId: string, target: { recordType: string; recordId: string; purpose?: string }) {
  const ctx = await as(userId);
  const id = newId();
  const photo = target.purpose === 'photo';
  const bytes = photo
    ? await sharp({ create: { width: 50 + (pictures += 1), height: 30, channels: 3, background: { r: pictures % 255, g: 99, b: 11 } } })
        .png()
        .toBuffer()
    : Buffer.from(`%PDF-1.7\n% ${newId()}\n%%EOF\n`);
  const announced = await announceUpload(ctx, id, {
    fileName: photo ? 'foto.png' : 'datei.pdf',
    sizeBytes: bytes.length,
    sha256: sha(bytes),
    target,
    onDuplicate: 'new',
  });
  if (announced.status !== 'ready') throw new Error(`setup: upload answered ${announced.status}`);
  return uploadContent(ctx, id, bytes);
}

describe('E2, E3 tasks', () => {
  let director: string;
  let anna: string;
  let ben: string;
  beforeAll(async () => {
    director = await createUser();
    await assignRole(director, 'LA', unitT);
    anna = await createUser();
    await assignRole(anna, 'EMP', unitT);
    ben = await createUser();
    await assignRole(ben, 'EMP', unitT);
    clearGrantCache();
  });

  // FR-C#0
  // KNOWN-ISSUE: review 05, F-27 (probe E2); the fix takes this mark off.
  it.fails('E2 a checklist photo removed after the item was answered, then "done" on a task without review', async () => {
    const template = newId();
    await createTemplate(await sa(), template, {
      kind: 'CHECKLIST',
      name: `Probe E2 ${tag} ${template.slice(-6)}`,
      use: 'LOCKED',
      content: {
        title: 'Regal prüfen',
        description: null,
        reviewRequired: false,
        proofRequired: false,
        compliance: false,
        items: [{ label: 'Regal sauber', kind: 'PASS_FAIL', photoRequired: true, target: null }],
      },
    } as never);
    const made = await createTask(await as(director), newId(), {
      unitId: unitT,
      title: `Probe E2 ${tag}`,
      assigneeUserId: anna,
      dueOn: dayFromToday(1),
      templateId: template,
    } as never);
    const { answerItem } = await import('../src/modules/tasks/checklist.service');
    let item = (await getChecklist(await as(anna), made.id)).items[0];
    if (!item) throw new Error('setup: no checklist item');
    // Controls: "done" with the item open; an answer without a photo.
    const controlOpen = await answer(completeTask(await as(anna), made.id, { version: made.version }));
    const controlNoPhoto = await answer(answerItem(await as(anna), made.id, 1, { version: item.version, result: 'DONE' } as never));
    const photo = await attach(anna, { recordType: 'ChecklistItem', recordId: item.id, purpose: 'photo' });
    const answered = await answer(answerItem(await as(anna), made.id, 1, { version: item.version, result: 'DONE' } as never));
    if (answered !== 'ok') throw new Error(`setup: answer with a photo answered ${answered}`);
    const removed = await answer(removeFromRecord(await as(anna), photo.id, photo.linkId));
    item = (await getChecklist(await as(anna), made.id)).items[0];
    const photos = await ownerQuery<{ n: string }>(
      pool,
      `SELECT count(*) AS n FROM file_links WHERE entity_type = 'ChecklistItem' AND entity_id = $1 AND unlinked_at IS NULL`,
      [item?.id],
    );
    const version = (await getTask(await as(anna), made.id)).version;
    const done = await answer(completeTask(await as(anna), made.id, { version }));
    const status = (await getTask(await as(director), made.id)).status;
    const obs = `control(done with open item)=${controlOpen} control(answer without photo)=${controlNoPhoto} answerWithPhoto=${answered} removePhotoWhileOpen=${removed} itemResultAfterRemoval=${(item as { result?: string } | undefined)?.result} photosLeft=${photos[0]?.n} completeTask=${done} statusNow=${status}`;
    out(`E2 ${obs}`);
    expect(bare(controlOpen) === 'CHECKLIST_INCOMPLETE' && bare(controlNoPhoto) === 'PHOTO_REQUIRED', `control ${obs}`).toBe(true);
    expect(removed !== 'ok' || status !== 'COMPLETED', `E2 ${obs}`).toBe(true);
  });

  // FR-C#1
  // KNOWN-ISSUE: review 05, F-28 (probe E3); the fix takes this mark off.
  it.fails('E3 the reason of a withdrawn comment in the task’s History, read by the reviewer', async () => {
    const reason = `Gehört nicht hierher ${tag}`;
    const made = await createTask(await as(director), newId(), {
      unitId: unitT,
      title: `Probe E3 ${tag}`,
      assigneeUserId: anna,
      dueOn: dayFromToday(1),
      reviewRequired: true,
      reviewerUserId: ben,
    } as never);
    const id = newId();
    await writeComment(await as(anna), id, {
      record: { type: 'Task', id: made.id },
      body: 'Der Schlüssel fehlt.',
      category: 'QUESTION',
    } as never);
    await withdrawComment(await as(director), id, { reason });
    const reasonFor = async (userId: string) =>
      (await recordComments(await as(userId), 'Task', made.id)).comments.find((c) => c.id === id)?.withdrawn?.reason ?? null;
    const benComments = await reasonFor(ben);
    const directorHistory = JSON.stringify(await recordHistoryPage(await as(director), 'Task', made.id));
    const benPage = await recordHistoryPage(await as(ben), 'Task', made.id);
    const benHistory = JSON.stringify(benPage);
    const entry = benPage.entries.find((e) => JSON.stringify(e).includes(reason));
    const obs = `control(ben's Comments panel reason)=${JSON.stringify(benComments)} control(director's History holds reason)=${directorHistory.includes(reason)} benHistoryEntries=${benPage.entries.length} benHistoryHoldsReason=${benHistory.includes(reason)}${entry ? ` entry=${JSON.stringify({ entity: entry.entity, action: entry.action, reason: (entry as { reason?: unknown }).reason })}` : ''}`;
    out(`E3 ${obs}`);
    expect(benComments === null && directorHistory.includes(reason), `control ${obs}`).toBe(true);
    expect(benHistory.includes(reason), `E3 ${obs}`).toBe(false);
  });
});

// ── E4 ───────────────────────────────────────────────────────────────────
// FR-D#2: an audit export after the asker lost one of the hotels it covers.

describe('E4 audit export after a hotel’s right is gone', () => {
  // KNOWN-ISSUE: review 05, F-30 (probe E4); the fix takes this mark off.
  it.fails('E4 a director of A and B exports, loses A, and downloads', async () => {
    const director = await createUser();
    await assignRole(director, 'LA', unitA);
    await assignRole(director, 'LA', unitB);
    clearGrantCache();
    const assignee = await createUser();
    await assignRole(assignee, 'EMP', unitA);
    await assignRole(assignee, 'EMP', unitB);
    clearGrantCache();
    for (const unitId of [unitA, unitB])
      await createTask(await as(director), newId(), {
        unitId,
        title: `Probe E4 ${tag}`,
        assigneeUserId: assignee,
        dueOn: dayFromToday(2),
      } as never);
    const make = async (filters: Record<string, string>) => {
      const id = newId();
      await requestExport(await as(director), id, { kind: 'audit', format: 'CSV', filters });
      await runExports();
      return id;
    };
    const all = await make({});
    const onlyA = await make({ unit: unitA });
    const onlyB = await make({ unit: unitB });
    const rowsOf = async (id: string) => {
      try {
        const file = await exportContent(await as(director), id);
        const lines = file.bytes.toString('utf8').split(/\r?\n/);
        return `ok(A rows=${lines.filter((l) => l.includes('"ZVA"')).length}, B rows=${lines.filter((l) => l.includes('"ZVB"')).length})`;
      } catch (error) {
        return code(error);
      }
    };
    const before = { all: await rowsOf(all), onlyA: await rowsOf(onlyA), onlyB: await rowsOf(onlyB) };
    await ownerQuery(pool, 'UPDATE role_assignments SET ended_at = now() WHERE user_id = $1 AND scope_unit_id = $2', [director, unitA]);
    clearGrantCache();
    const after = { all: await rowsOf(all), onlyA: await rowsOf(onlyA), onlyB: await rowsOf(onlyB) };
    // The last moment: past expiry, before the nightly job.
    await ownerQuery(pool, `UPDATE export_jobs SET expires_at = now() - interval '1 minute' WHERE id = $1`, [onlyB]);
    const expired = await rowsOf(onlyB);
    const obs = `before(all=${before.all} unit=A ${before.onlyA} unit=B ${before.onlyB}) afterLosingA(all=${after.all} unit=A ${after.onlyA} unit=B ${after.onlyB}) unitB-pastExpiry=${expired}`;
    out(`E4 ${obs}`);
    expect(
      before.all.startsWith('ok(A rows=') &&
        !before.all.startsWith('ok(A rows=0') &&
        before.onlyA.startsWith('ok') &&
        after.onlyB.startsWith('ok'),
      `control ${obs}`,
    ).toBe(true);
    expect(bare(expired), `E4 (expiry point) ${obs}`).toBe('NOT_FOUND');
    expect({ all: bare(after.all), onlyA: bare(after.onlyA) }, `E4 ${obs}`).toEqual({
      all: 'PERMISSION_DENIED',
      onlyA: 'PERMISSION_DENIED',
    });
  });
});

// ── E5 ───────────────────────────────────────────────────────────────────
// FR-D#5: the plain-number exception of csvCell.

describe('E5 csv cells', () => {
  // KNOWN-ISSUE: review 05, F-38 (probe E5); the fix takes this mark off.
  it.fails('E5 arithmetic made of digits and operators is written as text', () => {
    const controls = {
      '=1+1': csvCell('=1+1'),
      '+1+1': csvCell('+1+1'),
      '+49 331 555 1004': csvCell('+49 331 555 1004'),
      '-12,5': csvCell('-12,5'),
    };
    const probes = ['-1-1', '-10/2', '--5', '-(3)/(4)'];
    const written = Object.fromEntries(probes.map((value) => [value, csvCell(value)]));
    const obs = `controls=${JSON.stringify(controls)} probes=${JSON.stringify(written)}`;
    out(`E5 ${obs}`);
    expect(
      controls['=1+1'].startsWith(`"'`) && controls['+1+1'].startsWith(`"'`) && controls['+49 331 555 1004'] === '"+49 331 555 1004"',
      `control ${obs}`,
    ).toBe(true);
    expect(
      probes.filter((value) => !(written[value] as string).startsWith(`"'`)),
      `E5 ${obs}`,
    ).toEqual([]);
  });
});

// ── E6 ───────────────────────────────────────────────────────────────────
// FR-E#0: two people switch push on in turn in one browser.

describe('E6 push in a shared browser', () => {
  // KNOWN-ISSUE: review 05, F-31 (probe E6); the fix takes this mark off.
  it.fails('E6 two people take turns in one browser; the first is refused after the limit', async () => {
    const limit = await withScope(systemScope('probe'), (tx) => getSetting(tx, NOTIFICATION_SETTINGS.pushMaxDevicesPerAccount));
    const a = await createUser();
    await assignRole(a, 'EMP', unitP);
    const b = await createUser();
    await assignRole(b, 'EMP', unitP);
    const control = await createUser();
    await assignRole(control, 'EMP', unitP);
    clearGrantCache();
    const client = { ip: '127.0.0.1', userAgent: 'Mozilla/5.0 probe' };
    const keys = { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) };
    const endpoint = () => `https://fcm.googleapis.com/fcm/send/${newId()}`;
    const signIn = (userId: string, cookie: { deviceKey?: string | null; sessionToken?: string | null }) =>
      authTx((tx) =>
        startSession(tx, {
          user: { id: userId, kind: 'INTERNAL' },
          method: 'PASSWORD',
          deviceKey: cookie.deviceKey ?? null,
          previousSessionToken: cookie.sessionToken ?? null,
          client,
        }),
      );
    // Control: a person in a browser of their own, switching push on again and again, keeps one place.
    const own = await signIn(control, {});
    const controlAnswers: string[] = [];
    for (let n = 0; n < limit + 2; n += 1)
      controlAnswers.push(await answer(savePushSubscription(await as(control), own.sessionId, newId(), { endpoint: endpoint(), ...keys })));

    // The shared browser: its device cookie, its session cookie and its push address.
    const browser: { deviceKey: string | null; sessionToken: string | null; address: string } = {
      deviceKey: null,
      sessionToken: null,
      address: endpoint(),
    };
    const log: string[] = [];
    let lastA = '';
    for (let turn = 0; turn < 2 * (limit + 1); turn += 1) {
      const who = turn % 2 === 0 ? a : b;
      const session = await signIn(who, browser);
      browser.deviceKey = session.deviceKey;
      browser.sessionToken = session.sessionToken;
      const ctx = await as(who);
      let result = await answer(savePushSubscription(ctx, session.sessionId, newId(), { endpoint: browser.address, ...keys }));
      if (bare(result) === 'PUSH_DEVICE_TAKEN') {
        browser.address = endpoint();
        result = `TAKEN->${await answer(savePushSubscription(ctx, session.sessionId, newId(), { endpoint: browser.address, ...keys }))}`;
      }
      log.push(`${who === a ? 'A' : 'B'}${turn >> 1}:${result}`);
      if (who === a) lastA = result;
    }
    const open = await ownerQuery<{ n: string; dead: string }>(
      pool,
      `SELECT count(*) AS n,
              count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM sessions s WHERE s.device_id = p.device_id AND s.ended_at IS NULL)) AS dead
         FROM push_subscriptions p WHERE p.user_id = $1 AND p.revoked_at IS NULL`,
      [a],
    );
    const devices = await ownerQuery<{ n: string }>(pool, 'SELECT count(*) AS n FROM devices WHERE user_id = $1', [a]);
    const obs = `limit=${limit} control(own browser, ${limit + 2} enables)=${[...new Set(controlAnswers)].join(',')} turns=${log.join(' ')} A.devices=${devices[0]?.n} A.openSubscriptions=${open[0]?.n} ofWhichOnDevicesWithoutOpenSession=${open[0]?.dead} lastEnableOfA=${lastA}`;
    out(`E6 ${obs}`);
    expect(
      controlAnswers.every((x) => x === 'ok'),
      `control ${obs}`,
    ).toBe(true);
    expect(bare(lastA.replace(/^TAKEN->/, '')), `E6 ${obs}`).toBe('ok');
  });
});

// ── E7 ───────────────────────────────────────────────────────────────────
// FR-F#1: the answer sheet sends the newest READY or EXPIRED export; the service refuses an EXPIRED one.
// The screen cannot be run here: this probe shows the service half only.

describe('E7 answering a privacy request when the export has expired (service half)', () => {
  it('E7 the expired export is listed on the page data and refused by the answer', async () => {
    const subject = await createUser();
    const ctx = await sa();
    const requestId = newId();
    await enterDataRequest(ctx, subject, requestId, { receivedOn: dayFromToday(-2), reference: `Brief ${tag}` });
    const exportId = newId();
    await requestPersonExport(ctx, subject, exportId, { parts: ['account'], tableFormat: 'CSV', requestId });
    await runExports();
    await ownerQuery(pool, `UPDATE export_jobs SET status = 'EXPIRED' WHERE id = $1`, [exportId]);
    const page = await personDataExport(await sa(), subject);
    const listed = page.exports.map((job) => `${job.id === exportId ? 'this' : 'other'}:${job.state}`);
    const request = page.requests.find((r) => r.id === requestId) as { version: number } | undefined;
    if (!request) throw new Error('setup: the request is not on the page');
    const withExpired = await answer(
      answerDataRequest(await sa(), requestId, { version: request.version, handedOverOn: dayFromToday(0), exportJobId: exportId }),
    );
    const withNone = await answer(
      answerDataRequest(await sa(), requestId, { version: request.version, handedOverOn: dayFromToday(0), exportJobId: null }),
    );
    const obs = `pageExports=${JSON.stringify(listed)} answer(with the expired export)=${withExpired} answer(without export)=${withNone}`;
    out(`E7 ${obs}`);
    expect(listed, `control ${obs}`).toContain('this:EXPIRED');
    // The service half as declared (DP-5): an export that is not ready is refused on its own field; none is accepted.
    expect({ withExpired, withNone }, `E7 ${obs}`).toEqual({ withExpired: 'VALIDATION_ERROR(exportJobId:not_ready)', withNone: 'ok' });
  });
});

// ── E8 ───────────────────────────────────────────────────────────────────
// FR-G#1: a hotel's value whose central value was switched off while it was out of use.

describe('E8 a hotel value whose central value was switched off', () => {
  // KNOWN-ISSUE: review 05, F-38 (probe E8); the fix takes this mark off.
  it.fails('E8 the hotel has a way to bring the word back', async () => {
    const LIST = 'employee-function';
    const director = await createUser();
    await assignRole(director, 'LA', unitM);
    clearGrantCache();
    const la = () => as(director);
    const c = await createMasterValue(await sa(), newId(), { listKey: LIST, label: `ZentralC ${tag}` });
    const c2 = await createMasterValue(await sa(), newId(), { listKey: LIST, label: `ZentralD ${tag}` });
    // Control: a local value whose central value is in use comes back.
    const other = await createMasterValue(await la(), newId(), {
      listKey: LIST,
      label: `LokalK ${tag}`,
      unitId: unitM,
      centralMappingId: c2.id,
    });
    const otherOff = await deactivateMasterValue(await la(), other.id, { version: other.version });
    const controlBack = await answer(reactivateMasterValue(await la(), other.id, { version: otherOff.version }));
    // The case.
    const nameL = `LokalL ${tag}`;
    const l = await createMasterValue(await la(), newId(), { listKey: LIST, label: nameL, unitId: unitM, centralMappingId: c.id });
    const lOff = await deactivateMasterValue(await la(), l.id, { version: l.version });
    const centralOff = await answer(deactivateMasterValue(await sa(), c.id, { version: c.version }));
    if (centralOff !== 'ok') throw new Error(`setup: Central switching off C answered ${centralOff}`);
    const reactivate = await answer(reactivateMasterValue(await la(), l.id, { version: lOff.version }));
    const remap = await answer(updateMasterValue(await la(), l.id, { version: lOff.version, centralMappingId: c2.id }));
    const sameName = await answer(
      createMasterValue(await la(), newId(), { listKey: LIST, label: nameL, unitId: unitM, centralMappingId: c2.id }),
    );
    const obs = `control(reactivate a local value onto an active central value)=${controlBack} centralOffWithoutReplacement=${centralOff} hotel: reactivate=${reactivate} remapWhileInactive=${remap} newValueSameName=${sameName}`;
    out(`E8 ${obs}`);
    expect(controlBack, `control ${obs}`).toBe('ok');
    expect(
      [reactivate, remap, sameName].some((x) => x === 'ok'),
      `E8 ${obs}`,
    ).toBe(true);
  });
});

// ── E9, E10, E11: locations ──────────────────────────────────────────────

describe('E9, E10, E11 locations', () => {
  let director: string;
  let worker: string;
  let outsider: string;
  let lobbyType: string;
  beforeAll(async () => {
    director = await createUser();
    await assignRole(director, 'LA', unitL);
    worker = await createUser();
    await assignRole(worker, 'EMP', unitL);
    outsider = await createUser();
    await assignRole(outsider, 'EMP', unitO);
    clearGrantCache();
    lobbyType = (
      await system((tx) => tx.masterValue.findFirstOrThrow({ where: { listKey: 'area-type', code: 'lobby' }, select: { id: true } }))
    ).id;
  });
  const roleId = async (key: string) => (await system((tx) => tx.role.findUniqueOrThrow({ where: { key }, select: { id: true } }))).id;

  // S6#1
  // KNOWN-ISSUE: review 05, F-24 (probe E9); the fix takes this mark off.
  it.fails('E9 who counts as "works in this hotel" for the responsible person (LC-6)', async () => {
    const apt = await createLocation(await as(director), newId(), { unitId: unitL, kind: 'APARTMENT', number: `E9-${tag}` });
    const tryWith = async (userId: string) => {
      const current = await getLocation(await as(director), apt.id);
      return answer(
        updateLocation(await as(director), apt.id, { version: (current as { version: number }).version, responsibleUserId: userId }),
      );
    };
    const controlIn = await tryWith(worker);
    const controlOut = await tryWith(outsider);
    const day = 86_400_000;
    // (a) a role in the hotel that ran out yesterday.
    const expired = await createUser();
    await system(async (tx) =>
      tx.roleAssignment.create({
        data: {
          id: newId(),
          userId: expired,
          roleId: await roleId('EMP'),
          scopeType: 'UNIT',
          scopeUnitId: unitL,
          assignedById: superAdmin,
          validFrom: new Date(Date.now() - 10 * day),
          validTo: new Date(Date.now() - day),
        },
      }),
    );
    // (a2) a role in the hotel that starts next week.
    const planned = await createUser();
    await system(async (tx) =>
      tx.roleAssignment.create({
        data: {
          id: newId(),
          userId: planned,
          roleId: await roleId('EMP'),
          scopeType: 'UNIT',
          scopeUnitId: unitL,
          assignedById: superAdmin,
          validFrom: new Date(Date.now() + 7 * day),
        },
      }),
    );
    // (b) a payroll office account with its role in the hotel.
    const payroll = await createUser({ kind: 'PAYROLL_OFFICE' });
    await assignRole(payroll, 'PO', unitL);
    // (c) a person who works in the hotel through a hotel group.
    const group = newId();
    await system((tx) => tx.unitGroup.create({ data: { id: group, name: `Probe E9 ${tag}` } }));
    await system((tx) =>
      tx.unitGroupMember.create({
        data: { id: newId(), unitGroupId: group, memberUnitId: unitL, validFrom: new Date(Date.now() - 60_000) },
      }),
    );
    const grouped = await createUser();
    await system(async (tx) =>
      tx.roleAssignment.create({
        data: {
          id: newId(),
          userId: grouped,
          roleId: await roleId('GROUP_MANAGER'),
          scopeType: 'UNIT_GROUP',
          scopeUnitGroupId: group,
          reason: 'probe',
          assignedById: superAdmin,
        },
      }),
    );
    clearGrantCache();
    const groupedReaches = (await as(grouped)).grants.unitIds.includes(unitL);
    const results = {
      expired: await tryWith(expired),
      planned: await tryWith(planned),
      payrollOffice: await tryWith(payroll),
      unitGroup: await tryWith(grouped),
    };
    const obs = `control(EMP in hotel)=${controlIn} control(EMP elsewhere)=${bare(controlOut)} groupManagerReachesHotel=${groupedReaches} expiredRole=${results.expired} notYetStartedRole=${results.planned} payrollOfficeAccount=${results.payrollOffice} unitGroupScope=${results.unitGroup}`;
    out(`E9 ${obs}`);
    expect(controlIn === 'ok' && bare(controlOut) === 'VALIDATION_ERROR' && groupedReaches, `control ${obs}`).toBe(true);
    expect(
      {
        expired: bare(results.expired),
        planned: bare(results.planned),
        payrollOffice: bare(results.payrollOffice),
        unitGroup: results.unitGroup,
      },
      `E9 ${obs}`,
    ).toEqual({ expired: 'VALIDATION_ERROR', planned: 'VALIDATION_ERROR', payrollOffice: 'VALIDATION_ERROR', unitGroup: 'ok' });
  });

  // S6#2 (and S6#1 part 4: a responsible person who leaves stays named)
  // KNOWN-ISSUE: review 05, F-24 (probe E10); the fix takes this mark off.
  it.fails('E10 a change of the floor only, after the area type, the department or the person went away', async () => {
    const floor = async (id: string, label: string) => {
      const current = (await getLocation(await as(director), id)) as { version: number };
      return answer(updateLocation(await as(director), id, { version: current.version, floorLabel: label }));
    };
    // (a) the area type is taken out of use.
    const type = await createMasterValue(await sa(), newId(), { listKey: 'area-type', label: `Lager ${tag}` });
    const areaA = await createLocation(await as(director), newId(), {
      unitId: unitL,
      kind: 'AREA',
      name: `Lager E10 ${tag}`,
      areaTypeId: type.id,
    });
    const controlA = await floor(areaA.id, 'EG');
    await deactivateMasterValue(await sa(), type.id, { version: type.version });
    const afterType = await floor(areaA.id, 'UG');
    // (b) the department is switched off in the hotel.
    const dep = await createDepartment(await sa(), newId(), { code: `E${tag}`.toUpperCase().slice(0, 10), name: `Technik E10 ${tag}` });
    await setUnitDepartment(await sa(), unitL, dep.id, true);
    const areaB = await createLocation(await as(director), newId(), {
      unitId: unitL,
      kind: 'AREA',
      name: `Technik E10 ${tag}`,
      areaTypeId: lobbyType,
      responsibleDepartmentId: dep.id,
    });
    const controlB = await floor(areaB.id, 'EG');
    const off = await answer(setUnitDepartment(await sa(), unitL, dep.id, false));
    if (off !== 'ok') throw new Error(`setup: switching the department off answered ${off}`);
    const afterDepartment = await floor(areaB.id, 'UG');
    // (c) the responsible person's account is deactivated.
    const person = await createUser();
    await assignRole(person, 'EMP', unitL);
    clearGrantCache();
    const areaC = await createLocation(await as(director), newId(), {
      unitId: unitL,
      kind: 'AREA',
      name: `Garage E10 ${tag}`,
      areaTypeId: lobbyType,
      responsibleUserId: person,
    });
    const controlC = await floor(areaC.id, 'EG');
    await deactivateAccount(await sa(), person, { reason: 'Probe E10' });
    clearGrantCache();
    const stillNamed =
      ((await getLocation(await as(director), areaC.id)) as { responsible: { userId: string } | null }).responsible?.userId === person;
    const afterPerson = await floor(areaC.id, 'UG');
    const obs = `controls(floor change before)=${controlA},${controlB},${controlC} afterTypeDeactivated=${afterType} afterDepartmentSwitchedOff=${afterDepartment} afterPersonDeactivated=${afterPerson} deactivatedPersonStillNamedOnArea=${stillNamed}`;
    out(`E10 ${obs}`);
    expect([controlA, controlB, controlC], `control ${obs}`).toEqual(['ok', 'ok', 'ok']);
    expect({ afterType, afterDepartment, afterPerson }, `E10 ${obs}`).toEqual({
      afterType: 'ok',
      afterDepartment: 'ok',
      afterPerson: 'ok',
    });
  });

  // S6#3
  // KNOWN-ISSUE: review 05, F-24 (probe E11); the fix takes this mark off.
  it.fails('E11 the picker with a search, page 2', async () => {
    const director2 = await createUser();
    await assignRole(director2, 'LA', unitQ);
    clearGrantCache();
    for (const number of ['Q1.01', 'Q1.02', 'Q1.03', 'S2.07', 'T3.01', 'W4.01'])
      await createLocation(await as(director2), newId(), { unitId: unitQ, kind: 'APARTMENT', number });
    const ctx = await as(director2);
    const page1 = await pickLocations(ctx, unitQ, { q: 'Q1.', limit: 2 });
    const page2 = page1.nextCursor
      ? await pickLocations(ctx, unitQ, { q: 'Q1.', limit: 2, cursor: page1.nextCursor })
      : { items: [], nextCursor: null };
    const page3 = page2.nextCursor ? await pickLocations(ctx, unitQ, { q: 'Q1.', limit: 2, cursor: page2.nextCursor }) : null;
    const labels = (items: { label: string }[]) => items.map((i) => i.label);
    const obs = `page1=${JSON.stringify(labels(page1.items))} next=${Boolean(page1.nextCursor)} page2=${JSON.stringify(labels(page2.items))} page3=${page3 ? JSON.stringify(labels(page3.items)) : 'none'}`;
    out(`E11 ${obs}`);
    expect(labels(page1.items).every((l) => l.includes('Q1.')) && page1.nextCursor !== null, `control ${obs}`).toBe(true);
    expect(
      labels(page2.items).filter((l) => !l.includes('Q1.')),
      `E11 ${obs}`,
    ).toEqual([]);
  });
});
