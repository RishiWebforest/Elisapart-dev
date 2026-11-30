// Review 04, its probes as marked tests (decision 8 of the review, 30 Nov 2026). Each asserts the correct
// behaviour and is marked as an expected failure until its fix; a fix takes the mark off and changes
// nothing else in the test. Report: docs/reviews/2026-11-30-review-04-review-03-fixes-and-build-step-2.md.
// Probes: tasks, series, comments, file confirmations.
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  announceUpload,
  askToConfirm,
  buildAuthContext,
  clearGrantCache,
  completeTask,
  confirmAcknowledgment,
  createSeries,
  createTask,
  disconnectDb,
  endRoleAssignment,
  getTask,
  myOpenActions,
  newId,
  recordHistoryPage,
  removeFromRecord,
  reviewTask,
  runRecurringTasks,
  uploadContent,
  withdrawComment,
  writeComment,
  type CreateTaskInput,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday, system } from './helpers';

const out = (line: string) => {
  if (process.env.R4_OUT) appendFileSync(process.env.R4_OUT, `${line}\n`);
};
let unit: string;
let other: string;
let admin: string;
let director: string;
let directorB: string;
let anna: string;
let ben: string;
const owner = ownerPool();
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
const task = (overrides: Partial<CreateTaskInput> = {}): CreateTaskInput => ({
  unitId: unit,
  title: `Probe ${newId().slice(-6)}`,
  description: null,
  assigneeUserId: anna,
  dueOn: dayFromToday(3),
  ...overrides,
});
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function attach(userId: string, recordType: string, recordId: string, purpose?: string) {
  const ctx = await as(userId);
  const id = newId();
  const bytes = Buffer.from(`%PDF-1.7\n% ${newId()}\n%%EOF\n`);
  const announced = await announceUpload(ctx, id, {
    fileName: 'nachweis.pdf',
    sizeBytes: bytes.length,
    sha256: sha(bytes),
    target: purpose ? { recordType, recordId, purpose } : { recordType, recordId },
    onDuplicate: 'new',
  } as never);
  if (announced.status !== 'ready') throw new Error(announced.status);
  return uploadContent(ctx, id, bytes);
}

beforeAll(async () => {
  unit = await createUnit('ZQC');
  other = await createUnit('ZQD');
  admin = await createUser();
  await assignRole(admin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unit);
  directorB = await createUser();
  await assignRole(directorB, 'LA', other);
  anna = await createUser();
  await assignRole(anna, 'EMP', unit);
  ben = await createUser();
  await assignRole(ben, 'EMP', unit);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('tasks probes', () => {
  // KNOWN-ISSUE: review 04, F-01 (probe P2); fixed in the fix round for review 04.
  it.fails('P2 a file history does not name other people’s confirmations', async () => {
    const jonas = await createUser();
    await assignRole(jonas, 'EMP', unit);
    const fatima = await createUser();
    await assignRole(fatima, 'EMP', unit);
    clearGrantCache();
    const made = await createTask(
      await as(director),
      newId(),
      task({ assigneeUserId: jonas, reviewRequired: true, reviewerUserId: fatima }),
    );
    const tile = await attach(director, 'Task', made.id);
    const fileId = tile.id;
    await askToConfirm(await as(director), fileId, { userIds: [jonas, fatima] });
    const fatimaAction = (await myOpenActions(await as(fatima))).find((a) => a.fileId === fileId);
    if (!fatimaAction) throw new Error('setup: fatima has no open action');
    await confirmAcknowledgment(await as(fatima), fatimaAction.id);
    const fatimaName = (await system((tx) => tx.user.findUniqueOrThrow({ where: { id: fatima }, select: { displayName: true } })))
      .displayName;
    const page = await recordHistoryPage(await as(jonas), 'File', fileId);
    const text = JSON.stringify(page.entries);
    const summary = page.entries
      .map(
        (e) => `${e.entity}:${e.action}:actor=${e.actor.userId === fatima ? 'FATIMA' : e.actor.label}:changes=${JSON.stringify(e.changes)}`,
      )
      .join(' | ');
    out(`P2 entries for Jonas: ${summary}`);
    expect(page.entries.length, 'control: Jonas sees some history').toBeGreaterThan(0);
    expect(text.includes(fatima) || text.includes(fatimaName), `P2 Jonas's file history names Fatima: ${summary}`).toBe(false);
  });

  // KNOWN-ISSUE: review 04, F-02 (probe P3); fixed in the fix round for review 04.
  it.fails('P3 proof removed after hand-in', async () => {
    const made = await createTask(await as(director), newId(), task({ proofRequired: true, reviewRequired: true }));
    const tile = await attach(anna, 'Task', made.id);
    const handed = await completeTask(await as(anna), made.id, { version: made.version });
    if (handed.status !== 'FOR_REVIEW') throw new Error(`setup: status ${handed.status}`);
    const removal = await answer(removeFromRecord(await as(anna), tile.id, tile.linkId));
    const now = await getTask(await as(director), made.id);
    const approve = await answer(reviewTask(await as(director), made.id, { version: now.version, decision: 'APPROVE' }));
    const after = await getTask(await as(director), made.id);
    const proof = await ownerQuery<{ n: number }>(
      owner,
      `SELECT count(*)::int AS n FROM file_links WHERE entity_type = 'Task' AND entity_id = $1 AND unlinked_at IS NULL`,
      [made.id],
    );
    const obs = `removal=${removal} approve=${approve} final status=${after.status} proofMissing=${after.proofMissing} proofCount=${proof[0]?.n}`;
    out(`P3 ${obs}`);
    expect(removal !== 'ok' || approve !== 'ok', `P3 both succeeded: ${obs}`).toBe(true);
  });

  // KNOWN-ISSUE: review 04, F-03 (probe P4); fixed in the fix round for review 04.
  it.fails('P4 a daily series starting 60 days ago', async () => {
    const id = newId();
    const result = await answer(
      createSeries(await as(director), id, {
        unitId: unit,
        title: 'Probe series past',
        assigneeUserId: anna,
        rule: { every: 1, unit: 'DAY' },
        startsOn: dayFromToday(-60),
      } as never),
    );
    const rows = await ownerQuery<{ n: number }>(owner, `SELECT count(*)::int AS n FROM tasks WHERE series_id = $1`, [id]);
    const obs = `call=${result} tasks made=${rows[0]?.n}`;
    out(`P4 ${obs}`);
    expect(result !== 'ok' || (rows[0]?.n ?? 0) <= 10, `P4 ${obs}`).toBe(true);
  });

  it('P5 createSeries same id at once, and another hotel’s series id', async () => {
    const codes: string[] = [];
    const input = () =>
      ({
        unitId: unit,
        title: 'Probe series race',
        assigneeUserId: anna,
        rule: { every: 3, unit: 'DAY' },
        startsOn: dayFromToday(1),
      }) as never;
    for (let round = 0; round < 6; round += 1) {
      const id = newId();
      const ctx = await as(director);
      const [a, b] = await Promise.all([answer(createSeries(ctx, id, input())), answer(createSeries(ctx, id, input()))]);
      codes.push(a, b);
    }
    // Another hotel's series.
    const bEmp = await createUser();
    await assignRole(bEmp, 'EMP', other);
    clearGrantCache();
    const otherId = newId();
    await createSeries(await as(directorB), otherId, {
      unitId: other,
      title: 'B series',
      assigneeUserId: bEmp,
      rule: { every: 3, unit: 'DAY' },
      startsOn: dayFromToday(1),
    } as never);
    const cross = await answer(createSeries(await as(director), otherId, input()));
    codes.push(`cross=${cross}`);
    out(`P5 codes: ${codes.join(', ')}`);
    expect(
      codes.filter((c) => c.includes('non-app-error')),
      `P5 codes: ${codes.join(', ')}`,
    ).toEqual([]);
  });

  // KNOWN-ISSUE: review 04, F-21 (probe P19); fixed in the fix round for review 04.
  it.fails('P19 the creator withdraws a colleague’s comment on a finished task', async () => {
    const say = (record: string, body: string) => ({ record: { type: 'Task', id: record }, body });
    // Control: open task.
    const open = await createTask(await as(anna), newId(), task({ assigneeUserId: ben }));
    const c1 = await writeComment(await as(ben), newId(), say(open.id, 'offen'));
    const control = await answer(withdrawComment(await as(anna), c1.id, { reason: 'probe' }));
    // Completed task.
    const made = await createTask(await as(anna), newId(), task({ assigneeUserId: ben }));
    await completeTask(await as(ben), made.id, { version: made.version });
    const c2 = await writeComment(await as(ben), newId(), say(made.id, 'nach Abschluss'));
    const done = await answer(withdrawComment(await as(anna), c2.id, { reason: 'probe' }));
    // Also with the director as creator.
    const madeD = await createTask(await as(director), newId(), task({ assigneeUserId: ben }));
    await completeTask(await as(ben), madeD.id, { version: madeD.version });
    const c3 = await writeComment(await as(ben), newId(), say(madeD.id, 'nach Abschluss'));
    const doneD = await answer(withdrawComment(await as(director), c3.id, { reason: 'probe' }));
    const obs = `open task (EMP creator)=${control}; finished task (EMP creator)=${done}; finished task (LA creator)=${doneD}`;
    out(`P19 ${obs}`);
    expect(control, `control ${obs}`).toBe('ok');
    expect(done, `P19 ${obs}`).toBe('ok');
  });

  // KNOWN-ISSUE: review 04, F-19 (probe P23); fixed in the fix round for review 04.
  it.fails('P23 recurring job and a reviewer who lost access', async () => {
    const reviewer = await createUser();
    await assignRole(reviewer, 'EMP', unit);
    clearGrantCache();
    const id = newId();
    const made = await createSeries(await as(director), id, {
      unitId: unit,
      title: 'Probe reviewer series',
      assigneeUserId: anna,
      reviewRequired: true,
      reviewerUserId: reviewer,
      rule: { every: 3, unit: 'DAY' },
      startsOn: dayFromToday(1),
    } as never);
    const before = await ownerQuery<{ n: number }>(owner, `SELECT count(*)::int AS n FROM tasks WHERE series_id = $1`, [id]);
    const assignment = await system((tx) => tx.roleAssignment.findFirstOrThrow({ where: { userId: reviewer, scopeUnitId: unit } }));
    await endRoleAssignment(await as(admin), reviewer, assignment.id, { reason: 'probe' });
    clearGrantCache();
    const result = await runRecurringTasks(new Date(Date.now() + 6 * 86_400_000));
    const rows = await ownerQuery<{ occurrence_on: string; reviewer_user_id: string; created_at: Date }>(
      owner,
      `SELECT to_char(occurrence_on, 'YYYY-MM-DD') AS occurrence_on, reviewer_user_id, created_at FROM tasks WHERE series_id = $1 ORDER BY occurrence_on`,
      [id],
    );
    const newRows = rows.slice(before[0]?.n ?? 0);
    const obs = `firstTask=${made.firstTaskId ? 'yes' : 'no'} before=${before[0]?.n} job=${JSON.stringify(result)} new occurrences=${newRows.length} withLostReviewer=${newRows.filter((r) => r.reviewer_user_id === reviewer).length}`;
    out(`P23 ${obs}`);
    expect(newRows.filter((r) => r.reviewer_user_id === reviewer).length, `P23 ${obs}`).toBe(0);
  });

  it('P26 comment with the same id at once, and another hotel’s comment id', async () => {
    const say = (record: string, body: string) => ({ record: { type: 'Task', id: record }, body });
    const made = await createTask(await as(director), newId(), task());
    const codes: string[] = [];
    for (let round = 0; round < 6; round += 1) {
      const id = newId();
      const ctx = await as(anna);
      const [a, b] = await Promise.all([
        answer(writeComment(ctx, id, say(made.id, 'gleich'))),
        answer(writeComment(ctx, id, say(made.id, 'gleich'))),
      ]);
      codes.push(a, b);
    }
    const bEmp = await createUser();
    await assignRole(bEmp, 'EMP', other);
    clearGrantCache();
    const bTask = await createTask(await as(directorB), newId(), { ...task(), unitId: other, assigneeUserId: bEmp });
    const bComment = await writeComment(await as(directorB), newId(), say(bTask.id, 'B'));
    const cross = await answer(writeComment(await as(anna), bComment.id, say(made.id, 'kreuz')));
    codes.push(`cross=${cross}`);
    out(`P26 codes: ${codes.join(', ')}`);
    expect(
      codes.filter((c) => c.includes('non-app-error')),
      `P26 codes: ${codes.join(', ')}`,
    ).toEqual([]);
  });
});
