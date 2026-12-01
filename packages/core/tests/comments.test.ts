// Slice 2d part 2: comments on a task (COM-15; CM-1 to CM-8): reading and writing through the task's
// own check, the edit window held by the database too, corrections, withdrawing, mentions and their
// message, attachments on a comment, the same moment.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  announceUpload,
  buildAuthContext,
  clearGrantCache,
  createTask,
  disconnectDb,
  editComment,
  infoBoard,
  mentionable,
  newId,
  recordComments,
  recordFiles,
  uploadContent,
  withdrawComment,
  writeComment,
  type CreateTaskInput,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { deliverNotifications, ownerPool, ownerQuery } from '../src/testing';
import { assignRole, atTheSameMoment, createUnit, createUser, dayFromToday, historyOf } from './helpers';

let unit: string;
let other: string;
let director: string;
let anna: string;
let ben: string;
let outsider: string;
let dirk: string;
const owner = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const task = (overrides: Partial<CreateTaskInput> = {}): CreateTaskInput => ({
  unitId: unit,
  title: `Duschköpfe prüfen ${newId().slice(-6)}`,
  description: null,
  assigneeUserId: anna,
  dueOn: dayFromToday(3),
  ...overrides,
});
const say = (record: string, body: string, extra: Record<string, unknown> = {}) => ({
  record: { type: 'Task', id: record },
  body,
  ...extra,
});

beforeAll(async () => {
  unit = await createUnit('XCA');
  other = await createUnit('XCB');
  director = await createUser();
  await assignRole(director, 'LA', unit);
  anna = await createUser();
  await assignRole(anna, 'EMP', unit);
  ben = await createUser();
  await assignRole(ben, 'EMP', unit);
  outsider = await createUser();
  await assignRole(outsider, 'EMP', unit);
  dirk = await createUser();
  await assignRole(dirk, 'EMP', other);
  await deliverNotifications();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await owner.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('reading and writing (CM-1, CM-2)', () => {
  it('whoever may open the task reads and writes; the newest first, with the role; others get "not found"', async () => {
    const made = await createTask(await as(director), newId(), task());
    const first = await writeComment(await as(director), newId(), say(made.id, 'Bitte vor Freitag prüfen.', { category: 'QUESTION' }));
    expect(first).toMatchObject({ role: 'LA', category: 'QUESTION', body: 'Bitte vor Freitag prüfen.', edited: false });
    expect(first.editableUntil).not.toBeNull();
    const reply = await writeComment(await as(anna), newId(), say(made.id, 'Erledigt, Lieferschein anbei.'));
    expect(reply.role).toBe('EMP');
    const page = await recordComments(await as(anna), 'Task', made.id);
    expect(page.comments.map((c) => c.id)).toEqual([reply.id, first.id]);
    expect(page).toMatchObject({ total: 2, may: { write: true }, limits: { maxLength: 2000, editWindowMinutes: 15 } });
    // Another person's comment cannot be edited by anna, but she may not withdraw it either.
    expect(page.comments[1]?.may).toEqual({ edit: false, withdraw: false, correct: false });
    // An employee of the hotel who is not on the task, and someone of the other hotel.
    expect(await answer(recordComments(await as(outsider), 'Task', made.id))).toBe('NOT_FOUND');
    expect(await answer(recordComments(await as(dirk), 'Task', made.id))).toBe('NOT_FOUND');
    expect(await answer(writeComment(await as(outsider), newId(), say(made.id, 'Hallo')))).toBe('NOT_FOUND');
    // Records that take no comments in this slice.
    expect(await answer(recordComments(await as(director), 'Unit', unit))).toBe('NOT_FOUND');
    // The history says a comment was written, never what it says.
    const history = await historyOf(await as(director), 'Task', made.id);
    expect(history.filter((entry) => entry.entity === 'Comment').map((entry) => entry.action)).toEqual(['CREATE', 'CREATE']);
    expect(JSON.stringify(history)).not.toContain('Lieferschein');
  });

  it('the same id twice writes one comment; empty, too long and an unknown category are refused', async () => {
    const made = await createTask(await as(director), newId(), task());
    const id = newId();
    const ctx = await as(anna);
    // Both at the same moment, for real: each has looked ("no such comment yet") and waits to write, held by a
    // lock on the author's account that writing a comment needs; then both go. The second meets the first's
    // row and answers with it (X-19).
    const [a, b] = await atTheSameMoment(
      (tx) => tx.$queryRaw`SELECT 1 AS locked FROM users WHERE id = ${anna}::uuid FOR UPDATE`,
      [() => writeComment(ctx, id, say(made.id, 'Einmal')), () => writeComment(ctx, id, say(made.id, 'Einmal'))],
    );
    expect(a?.id).toBe(id);
    expect(b?.id).toBe(id);
    expect((await recordComments(ctx, 'Task', made.id)).total).toBe(1);
    expect(await answer(writeComment(ctx, newId(), say(made.id, '   ')))).toBe('VALIDATION_ERROR');
    expect(await answer(writeComment(ctx, newId(), say(made.id, 'x'.repeat(2001))))).toBe('VALIDATION_ERROR');
    expect(await answer(writeComment(ctx, newId(), say(made.id, 'Hallo', { category: 'GOSSIP' })))).toBe('VALIDATION_ERROR');
    // The same id by someone else, or for another record, is not that comment.
    expect(await answer(writeComment(await as(director), id, say(made.id, 'Einmal')))).toBe('NOT_FOUND');
  });
});

describe('the edit window, corrections and withdrawing (CM-3, CM-4)', () => {
  it('the author edits within the window, the earlier text is kept; after it only a correction; the database holds it too', async () => {
    const made = await createTask(await as(director), newId(), task());
    const ctx = await as(anna);
    const written = await writeComment(ctx, newId(), say(made.id, 'Zehn Duschköpfe'));
    const edited = await editComment(ctx, written.id, { version: written.version, body: 'Zwölf Duschköpfe', category: 'NOTE' });
    expect(edited).toMatchObject({ body: 'Zwölf Duschköpfe', category: 'NOTE', edited: true });
    const kept = await ownerQuery<{ body: string }>(owner, 'SELECT body FROM comment_revisions WHERE comment_id = $1', [written.id]);
    expect(kept.map((row) => row.body)).toEqual(['Zehn Duschköpfe']);
    // Someone else, an old version.
    expect(await answer(editComment(await as(director), written.id, { version: edited.version, body: 'Nein' }))).toBe('PERMISSION_DENIED');
    expect(await answer(editComment(ctx, written.id, { version: written.version, body: 'Alt' }))).toBe('VERSION_CONFLICT');
    // The window passes.
    await ownerQuery(owner, `ALTER TABLE comments DISABLE TRIGGER comments_guard`);
    await ownerQuery(owner, `UPDATE comments SET editable_until = now() - interval '1 minute' WHERE id = $1`, [written.id]);
    await ownerQuery(owner, `ALTER TABLE comments ENABLE TRIGGER comments_guard`);
    expect(await answer(editComment(ctx, written.id, { version: edited.version, body: 'Zu spät' }))).toBe('INVALID_STATE');
    await expect(ownerQuery(owner, `UPDATE comments SET body = 'Zu spät' WHERE id = $1`, [written.id])).rejects.toThrow(
      /COMMENT_EDIT_WINDOW/,
    );
    const shown = (await recordComments(ctx, 'Task', made.id)).comments[0];
    expect(shown?.may).toMatchObject({ edit: false, correct: true });
    expect(shown?.editableUntil).toBeNull();
    // The correction points at it; only the author corrects.
    const correction = await writeComment(ctx, newId(), say(made.id, 'Es waren elf.', { correctsId: written.id }));
    expect(correction.corrects).toMatchObject({ id: written.id });
    expect(await answer(writeComment(await as(director), newId(), say(made.id, 'Nein', { correctsId: written.id })))).toBe(
      'PERMISSION_DENIED',
    );
  });

  it('the author withdraws without a reason, who manages the task with one, nobody else; one-way, also in the database', async () => {
    const made = await createTask(await as(director), newId(), task());
    const mine = await writeComment(await as(anna), newId(), say(made.id, 'Falscher Raum'));
    const gone = await withdrawComment(await as(anna), mine.id);
    expect(gone).toMatchObject({ body: null, withdrawn: { reason: null } });
    expect(await answer(withdrawComment(await as(anna), mine.id))).toBe('INVALID_STATE');
    expect(await answer(editComment(await as(anna), mine.id, { version: gone.version, body: 'Doch' }))).toBe('INVALID_STATE');
    await expect(
      ownerQuery(owner, `UPDATE comments SET withdrawn_at = NULL, withdrawn_by_id = NULL WHERE id = $1`, [mine.id]),
    ).rejects.toThrow(/COMMENT_WITHDRAWN/);
    const rude = await writeComment(await as(anna), newId(), say(made.id, 'Etwas, das nicht stehen bleiben soll'));
    expect(await answer(withdrawComment(await as(director), rude.id))).toBe('REASON_REQUIRED');
    const taken = await withdrawComment(await as(director), rude.id, { reason: 'Gehört nicht hierher' });
    expect(taken.withdrawn).toMatchObject({ reason: 'Gehört nicht hierher' });
    const third = await writeComment(await as(director), newId(), say(made.id, 'Bleibt'));
    expect(await answer(withdrawComment(await as(anna), third.id, { reason: 'Weil' }))).toBe('PERMISSION_DENIED');
    // The text of a withdrawn comment is in no answer.
    const page = await recordComments(await as(anna), 'Task', made.id);
    expect(JSON.stringify(page)).not.toContain('nicht stehen bleiben');
    const history = await historyOf(await as(director), 'Task', made.id);
    expect(history.find((entry) => entry.reason === 'Gehört nicht hierher')?.changes).toEqual([
      { field: 'withdrawn', old: false, new: true },
    ]);
  });

  it('two edits at the same moment: one wins, the other gets the version conflict', async () => {
    const made = await createTask(await as(director), newId(), task());
    const ctx = await as(anna);
    const written = await writeComment(ctx, newId(), say(made.id, 'Start'));
    const results = await Promise.all([
      answer(editComment(ctx, written.id, { version: written.version, body: 'Eins' })),
      answer(editComment(ctx, written.id, { version: written.version, body: 'Zwei' })),
    ]);
    expect(results.sort()).toEqual(['VERSION_CONFLICT', 'ok']);
    const kept = await ownerQuery<{ n: number }>(owner, 'SELECT count(*)::int AS n FROM comment_revisions WHERE comment_id = $1', [
      written.id,
    ]);
    expect(kept[0]?.n).toBe(1);
  });

  it('the database refuses an external comment on every type of this slice', async () => {
    const made = await createTask(await as(director), newId(), task());
    const written = await writeComment(await as(anna), newId(), say(made.id, 'Intern'));
    await expect(ownerQuery(owner, `UPDATE comments SET layer = 'EXTERNAL' WHERE id = $1`, [written.id])).rejects.toThrow();
  });
});

describe('mentions (CM-5)', () => {
  it('offers people of the hotel who may open the task; a mention tells them once, never with the text', async () => {
    const made = await createTask(await as(director), newId(), task({ assigneeUserId: ben }));
    // By name: the group-wide Super Admins of other test files may open every task too.
    const [named] = await ownerQuery<{ name: string }>(owner, 'SELECT display_name AS name FROM users WHERE id = $1', [ben]);
    const offered = await mentionable(await as(director), 'Task', made.id, named?.name ?? '');
    expect(offered.map((p) => p.userId)).toContain(ben);
    expect(offered.map((p) => p.userId)).not.toContain(outsider);
    expect(offered.map((p) => p.userId)).not.toContain(dirk);
    expect(offered.map((p) => p.userId)).not.toContain(director);
    // Neither the colleague who may not open the task nor the other hotel's employee, by their names.
    for (const person of [outsider, dirk]) {
      const [row] = await ownerQuery<{ name: string }>(owner, 'SELECT display_name AS name FROM users WHERE id = $1', [person]);
      expect((await mentionable(await as(director), 'Task', made.id, row?.name ?? '')).map((p) => p.userId)).not.toContain(person);
    }
    expect(await answer(writeComment(await as(director), newId(), say(made.id, '@Jemand', { mentions: [outsider] })))).toBe(
      'MENTION_NOT_ALLOWED',
    );
    const written = await writeComment(await as(director), newId(), say(made.id, 'Bitte geheime Details prüfen', { mentions: [ben] }));
    expect(written.mentions.map((m) => m.userId)).toEqual([ben]);
    await deliverNotifications();
    const board = await infoBoard(await as(ben));
    const mine = board.items.filter((item) => item.event === 'comments.comment.mentioned');
    expect(mine).toHaveLength(1);
    expect(JSON.stringify(mine)).not.toContain('geheime');
    // An edit that keeps the mention tells nobody again.
    await editComment(await as(director), written.id, { version: written.version, body: 'Bitte prüfen', mentions: [ben] });
    await deliverNotifications();
    expect((await infoBoard(await as(ben))).items.filter((item) => item.event === 'comments.comment.mentioned')).toHaveLength(1);
  });
});

describe('attachments on a comment (CM-6)', () => {
  const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  async function attach(userId: string, commentId: string) {
    const ctx = await as(userId);
    const id = newId();
    const bytes = Buffer.from(`%PDF-1.7\n% ${newId()}\n%%EOF\n`);
    const announced = await announceUpload(ctx, id, {
      fileName: 'lieferschein.pdf',
      sizeBytes: bytes.length,
      sha256: sha(bytes),
      target: { recordType: 'Comment', recordId: commentId, purpose: 'attachment' },
      onDuplicate: 'new',
    });
    if (announced.status !== 'ready') throw new Error(announced.status);
    return uploadContent(ctx, id, bytes);
  }

  it('the author attaches while the comment may be edited; others read them; withdrawn hides them', async () => {
    const made = await createTask(await as(director), newId(), task());
    const written = await writeComment(await as(anna), newId(), say(made.id, 'Lieferschein anbei'));
    await attach(anna, written.id);
    expect((await recordComments(await as(director), 'Task', made.id)).comments[0]?.attachments).toBe(1);
    expect((await recordFiles(await as(director), 'Comment', written.id)).files).toHaveLength(1);
    expect(await answer(attach(director, written.id))).toBe('INVALID_STATE');
    expect(await answer(recordFiles(await as(outsider), 'Comment', written.id))).toBe('NOT_FOUND');
    await withdrawComment(await as(anna), written.id);
    expect(await answer(recordFiles(await as(director), 'Comment', written.id))).toBe('NOT_FOUND');
  });
});
