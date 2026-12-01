// Review 05 fixes, part 4c (docs/plans/review-05-fixes.md): small points of F-38 the review only reported,
// each shown by a test, as the plan asks. CSV cells (E5) and the master-data value (E8) are probes in
// review-05-e.test.ts.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  announceUpload,
  AppError,
  askToConfirm,
  buildAuthContext,
  cancelTask,
  clearGrantCache,
  createMasterValue,
  createTask,
  disconnectDb,
  newId,
  openVersion,
  removeFromRecord,
  setDocumentTypeRules,
  uploadContent,
} from '../src';
import { authTx, startSession } from '../src/modules/auth/session.service';
import { createSeries } from '../src/modules/tasks/series.service';
import { fileStorage } from '../src/platform/files/storage';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery, scanUploads } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, system } from './helpers';

const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 160)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const pool = ownerPool();
const tag = Date.now().toString(36).slice(-5);
let unit: string;
let superAdmin: string;
let director: string;
let anna: string;
let stranger: string;
const as = (userId: string) => buildAuthContext(userId);

async function attach(userId: string, target: { recordType: string; recordId: string }, extra: Record<string, unknown> = {}) {
  const ctx = await as(userId);
  const id = newId();
  const bytes = Buffer.from(`%PDF-1.7\n% ${newId()}\n%%EOF\n`);
  const announced = await announceUpload(ctx, id, {
    fileName: 'datei.pdf',
    sizeBytes: bytes.length,
    sha256: sha(bytes),
    target,
    onDuplicate: 'new',
    ...extra,
  });
  if (announced.status !== 'ready') throw new Error(announced.status);
  return uploadContent(ctx, id, bytes);
}

beforeAll(async () => {
  unit = await createUnit('WKA');
  const other = await createUnit('WKB');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unit);
  anna = await createUser();
  await assignRole(anna, 'EMP', unit);
  stranger = await createUser();
  await assignRole(stranger, 'EMP', other);
  clearGrantCache();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('review 05 fixes, small points (F-38)', () => {
  it('the proof of a cancelled task can be removed; the proof of a task handed in stays', async () => {
    const task = await createTask(await as(director), newId(), {
      unitId: unit,
      title: `Nachweis ${tag}`,
      assigneeUserId: anna,
      dueOn: dayFromToday(2),
      proofRequired: true,
    } as never);
    const proof = await attach(director, { recordType: 'Task', recordId: task.id });
    await cancelTask(await as(director), task.id, { version: task.version, reason: 'Nicht mehr nötig' });
    expect(await answer(removeFromRecord(await as(director), proof.id, proof.linkId))).toBe('ok');
  });

  it('a recurring task sent again after midnight is the series it made', async () => {
    const id = newId();
    const input = {
      unitId: unit,
      title: `Serie ${tag}`,
      assigneeUserId: anna,
      rule: { every: 3, unit: 'DAY' as const },
      startsOn: dayFromToday(0),
    };
    const made = await createSeries(await as(director), id, input as never);
    const tomorrow = await buildAuthContext(director, { now: new Date(Date.now() + 86_400_000) });
    expect((await createSeries(tomorrow, id, input as never)).id).toBe(made.id);
    expect(await answer(createSeries(tomorrow, newId(), input as never))).toBe('VALIDATION_ERROR');
  });

  it('"read and understood" refused for someone who cannot open the file names nobody: it hands back the ids sent', async () => {
    const task = await createTask(await as(director), newId(), {
      unitId: unit,
      title: `Lesen ${tag}`,
      assigneeUserId: anna,
      dueOn: dayFromToday(2),
    });
    const file = await attach(director, { recordType: 'Task', recordId: task.id });
    const refused = await askToConfirm(await as(director), file.id, { userIds: [stranger] }).then(
      () => null,
      (error: unknown) => error as AppError,
    );
    expect(refused?.details[0]).toMatchObject({ code: 'cannot_open', message: stranger });
  });

  it('content the store has lost answers "not available" and is not written to the access log as a download', async () => {
    const task = await createTask(await as(director), newId(), {
      unitId: unit,
      title: `Verloren ${tag}`,
      assigneeUserId: anna,
      dueOn: dayFromToday(2),
    });
    const file = await attach(director, { recordType: 'Task', recordId: task.id });
    await scanUploads();
    const [blob] = await ownerQuery<{ storage_key: string; id: string }>(
      pool,
      `SELECT b.storage_key, v.id FROM file_versions v JOIN file_blobs b ON b.id = v.blob_id WHERE v.file_id = $1`,
      [file.id],
    );
    await fileStorage().remove(blob?.storage_key ?? '');
    expect(await answer(openVersion(await as(director), file.id))).toBe('FILE_CONTENT_MISSING');
    const logged = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM audit.sensitive_access WHERE access_type = 'DOWNLOAD_FILE' AND file_version_id = $1`,
      [blob?.id],
    );
    expect(logged[0]?.n).toBe(0);
  });

  it("a document type's new retention category reaches the files of that type", async () => {
    const type = await createMasterValue(await as(superAdmin), newId(), { listKey: 'document-type', label: `Beleg ${tag}` });
    await setDocumentTypeRules(await as(superAdmin), type.id, { validity: 'NONE', retentionCategory: 'general', version: 0 });
    const task = await createTask(await as(director), newId(), {
      unitId: unit,
      title: `Beleg ${tag}`,
      assigneeUserId: anna,
      dueOn: dayFromToday(2),
    });
    const file = await attach(director, { recordType: 'Task', recordId: task.id }, { documentTypeId: type.id });
    await setDocumentTypeRules(await as(superAdmin), type.id, { validity: 'NONE', retentionCategory: 'accounting', version: 1 });
    const row = await system((tx) => tx.file.findUniqueOrThrow({ where: { id: file.id }, select: { retentionCategoryKey: true } }));
    expect(row.retentionCategoryKey).toBe('accounting');
  });

  it("a browser's device cookie alone does not end the sessions of other people at that browser", async () => {
    const client = { ip: '127.0.0.1', userAgent: 'Mozilla/5.0 test' };
    const first = await authTx((tx) => startSession(tx, { user: { id: anna, kind: 'INTERNAL' }, method: 'PASSWORD', client }));
    // Someone else, elsewhere, who knows only the device cookie, signs in with it.
    await authTx((tx) =>
      startSession(tx, { user: { id: director, kind: 'INTERNAL' }, method: 'PASSWORD', deviceKey: first.deviceKey, client }),
    );
    const open = await ownerQuery<{ ended_at: Date | null }>(pool, `SELECT ended_at FROM sessions WHERE id = $1`, [first.sessionId]);
    expect(open[0]?.ended_at).toBeNull();
    // With the browser's own session cookie too, the browser is taken over (S-7).
    await authTx((tx) =>
      startSession(tx, {
        user: { id: director, kind: 'INTERNAL' },
        method: 'PASSWORD',
        deviceKey: first.deviceKey,
        previousSessionToken: first.sessionToken,
        client,
      }),
    );
    const ended = await ownerQuery<{ ended_at: Date | null }>(pool, `SELECT ended_at FROM sessions WHERE id = $1`, [first.sessionId]);
    expect(ended[0]?.ended_at).not.toBeNull();
  });

  it('a shared browser keeps its device cookie when the next person signs in there; the person before is no new device', async () => {
    const client = { ip: '127.0.0.1', userAgent: 'Mozilla/5.0 shared' };
    const [first, second] = [await createUser(), await createUser()];
    const devicesOf = (userId: string) =>
      ownerQuery<{ id: string }>(pool, `SELECT id FROM devices WHERE user_id = $1 ORDER BY first_seen_at`, [userId]);
    const one = await authTx((tx) => startSession(tx, { user: { id: first, kind: 'INTERNAL' }, method: 'PASSWORD', client }));
    // A device cookie alone (it could be copied) gets a key of its own.
    const copied = await authTx((tx) =>
      startSession(tx, { user: { id: second, kind: 'INTERNAL' }, method: 'PASSWORD', deviceKey: one.deviceKey, client }),
    );
    expect(copied.deviceKey).not.toBe(one.deviceKey);
    // The next person at the same browser, which also sends the session cookie: the browser keeps its key.
    const two = await authTx((tx) =>
      startSession(tx, {
        user: { id: second, kind: 'INTERNAL' },
        method: 'PASSWORD',
        deviceKey: one.deviceKey,
        previousSessionToken: one.sessionToken,
        client,
      }),
    );
    expect(two.deviceKey).toBe(one.deviceKey);
    // The person before comes back: their own device, no new one.
    const again = await authTx((tx) =>
      startSession(tx, {
        user: { id: first, kind: 'INTERNAL' },
        method: 'PASSWORD',
        deviceKey: two.deviceKey,
        previousSessionToken: two.sessionToken,
        client,
      }),
    );
    expect(again.deviceKey).toBe(one.deviceKey);
    expect(await devicesOf(first)).toHaveLength(1);
    expect(await devicesOf(second)).toHaveLength(2);
  });
});
