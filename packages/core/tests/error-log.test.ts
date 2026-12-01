// Slice 2h part 1: keeping errors (ER-1 to ER-9), the problem reports on System status (PB-1 to PB-4),
// job runs readable at group level and pruned. Written first: keeping an error never does harm.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  captureError,
  changeProblemReport,
  clearGrantCache,
  disconnectDb,
  errorGroupDetail,
  errorReferenceFor,
  listErrorGroups,
  listProblemReports,
  MAX_PER_HOUR,
  newId,
  problemReportDetail,
  pruneErrors,
  pruneJobRuns,
  recordJobRun,
  replyToProblemReport,
  reportProblem,
  routePattern,
  scrub,
  setErrorGroupState,
  summarise,
  systemStatus,
} from '../src';
import { moduleOf } from '../src/platform/error-log/summary';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, system } from './helpers';

const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
/** An error whose message and place are this test's own, so runs never meet. */
const failure = (text: string) => new Error(text);

let unit: string;
let admin: string;
let director: string;
let anna: string;

beforeAll(async () => {
  unit = await createUnit('ERA');
  admin = await createUser();
  await assignRole(admin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unit);
  anna = await createUser();
  await assignRole(anna, 'EMP', unit);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await pool.end();
  await disconnectDb();
});

describe('what is kept of an error (ER-3, ER-4, D-6)', () => {
  it('takes out addresses, ids, numbers and quoted values; keeps the kind and the place', () => {
    expect(
      scrub('Unique constraint failed on "users_email_key" for anna.meyer@example.test (id 01a22b48-282d-75f2-8fc3-687be53cd21e, 42 rows)'),
    ).toBe('Unique constraint failed on "…" for <e-mail> (id <id>, # rows)');
    expect(scrub("Guest 'Jonas Richter' not found in `tasks`")).toBe("Guest '…' not found in `…`");
    const summary = summarise(failure('Zimmer 204 nicht gefunden'));
    expect(summary.kind).toBe('Error');
    expect(summary.message).toBe('Zimmer # nicht gefunden');
    expect(summary.frames[0]).toMatch(/^packages\/core\/tests\/error-log\.test\.ts:\d+$/);
    expect(summary.frames.length).toBeLessThanOrEqual(5);
    expect(routePattern('/api/v1/tasks/01a22b48-282d-75f2-8fc3-687be53cd21e/checklist/items/2?x=1')).toBe(
      '/api/v1/tasks/:id/checklist/items/:id',
    );
  });
});

describe('keeping an error never does harm (ER-5)', () => {
  it('identical failures are one group; a flood is counted, not stored one by one', async () => {
    const tag = newId().slice(-8);
    const route = `/api/v1/test-${tag}`;
    // One failure, met again and again: the same kind, message and place in the code.
    const error = failure(`kaputt ${tag}`);
    const first = await captureError({ source: 'API', route, error, userId: anna, unitId: unit });
    expect(first?.reference).toMatch(/^E-[2-9A-HJKMNP-Z]{5}$/);
    // The same failure a hundred times at once: one group with the right count.
    const many = await Promise.all(Array.from({ length: 100 }, () => captureError({ source: 'API', route, error, userId: anna })));
    expect(many.every((kept) => kept?.groupId === first?.groupId)).toBe(true);
    const [group] = await ownerQuery<{ event_count: number; state: string }>(
      pool,
      `SELECT event_count, state FROM error_groups WHERE id = $1`,
      [first?.groupId],
    );
    expect(group).toMatchObject({ event_count: 101, state: 'OPEN' });
    const stored = await ownerQuery<{ n: string }>(pool, `SELECT count(*) AS n FROM error_events WHERE group_id = $1`, [first?.groupId]);
    expect(Number(stored[0]?.n)).toBeLessThanOrEqual(MAX_PER_HOUR + 5);
    expect(Number(stored[0]?.n)).toBeGreaterThanOrEqual(1);
    // A different place or kind is another group.
    const other = await captureError({ source: 'API', route: `${route}/other`, error });
    expect(other?.groupId).not.toBe(first?.groupId);
    const typed = await captureError({ source: 'API', route, error: new TypeError(`kaputt ${tag}`) });
    expect(typed?.groupId).not.toBe(first?.groupId);
  });

  it('nothing of the message that could name a person is stored; an unusable input is still kept; it never throws', async () => {
    const tag = newId().slice(-8);
    const kept = await captureError({
      source: 'PAGE',
      route: `/tasks/${newId()}`,
      error: failure(`Mail an "jonas.richter@example.test" für 'Jonas Richter' ${tag} fehlgeschlagen`),
      digest: `digest-${tag}`,
    });
    const [event] = await ownerQuery<{ message: string; route: string; frames: string[] }>(
      pool,
      `SELECT message, route, frames FROM error_events WHERE reference = $1`,
      [kept?.reference],
    );
    expect(event?.message).not.toContain('jonas');
    expect(event?.message).not.toContain('Jonas');
    expect(event?.route).toBe('/tasks/:id');
    // Not an Error at all, and ids that are no ids: kept, not thrown.
    expect(await answer(captureError({ source: 'JOB', route: 'test.queue', error: 'nur ein Text', userId: 'kein-uuid' }))).toBe('ok');
    expect(await answer(captureError({ source: 'JOB', route: null, error: undefined }))).toBe('ok');
  });

  it('a person finds the reference of their own failed page, not someone else’s', async () => {
    const digest = `digest-${newId()}`;
    // ER-10: the failure is noted for the person whose session the failing request carried.
    const kept = await captureError({ source: 'PAGE', route: '/tasks', error: failure(`Seite ${digest}`), digest, userId: anna });
    expect(await errorReferenceFor(anna, digest)).toBe(kept?.reference);
    expect(await errorReferenceFor(director, digest)).toBeNull();
    expect(await errorReferenceFor(anna, 'unknown')).toBeNull();
    // The same failure met by the director has the same code and a reference of its own: each finds theirs.
    const second = await captureError({ source: 'PAGE', route: '/tasks', error: failure(`Seite ${digest}`), digest, userId: director });
    expect(second?.reference).not.toBe(kept?.reference);
    expect(await errorReferenceFor(director, digest)).toBe(second?.reference);
    expect(await errorReferenceFor(anna, digest)).toBe(kept?.reference);
    // A failure without a person (nobody was signed in) is not handed to whoever asks first.
    const nobody = `digest-${newId()}`;
    await captureError({ source: 'PAGE', route: '/tasks', error: failure(`Seite ${nobody}`), digest: nobody });
    expect(await errorReferenceFor(anna, nobody)).toBeNull();
    expect(await errorReferenceFor(director, nobody)).toBeNull();
  });

  it('a failure is filed under the area it happened in (ER-10)', () => {
    // Pages, as the framework names their route: folders that only group pages and the file name say nothing.
    expect(moduleOf('PAGE', '/(app)/tasks/[id]/page')).toBe('tasks');
    expect(moduleOf('PAGE', '/(app)/tasks/page')).toBe('tasks');
    expect(moduleOf('PAGE', '/(app)/settings/system/page')).toBe('system');
    expect(moduleOf('PAGE', '/(app)/settings/users/[id]/sessions/page')).toBe('users');
    expect(moduleOf('PAGE', '/(app)/account/privacy/page')).toBe('privacy');
    expect(moduleOf('PAGE', '/(app)/page')).toBe('home');
    expect(moduleOf('PAGE', '/(app)/layout')).toBe('home');
    expect(moduleOf('PAGE', '/(auth)/sign-in/page')).toBe('sign-in');
    // API routes and jobs, as before.
    expect(moduleOf('API', '/api/v1/tasks/:id')).toBe('tasks');
    expect(moduleOf('API', '/api/v1/admin/users/:id')).toBe('users');
    expect(moduleOf('API', '/api/v1/settings/:id')).toBe('settings');
    expect(moduleOf('JOB', 'notifications.tick')).toBe('notifications');
    expect(moduleOf('API', null)).toBe('platform');
  });

  it('a problem report is linked only to an error the reporter met themselves (ER-10)', async () => {
    const tag = newId().slice(-8);
    const theirs = await captureError({ source: 'PAGE', route: '/tasks', error: failure(`Fremd ${tag}`), userId: director });
    const own = await captureError({ source: 'PAGE', route: '/tasks', error: failure(`Eigen ${tag}`), userId: anna });
    const asAnna = await as(anna);
    const report = (errorReference: string | undefined) =>
      reportProblem(asAnna, newId(), {
        area: 'Aufgaben',
        page: '/tasks',
        occurredAt: new Date().toISOString(),
        description: `Verweis ${tag}`,
        errorReference,
      });
    const withTheirs = await report(theirs?.reference);
    const withOwn = await report(own?.reference);
    // The reference someone else got stays in the report as the text it is, without a link to their failure.
    expect(await problemReportDetail(await as(admin), withTheirs.id)).toMatchObject({
      errorReference: theirs?.reference,
      errorGroupId: null,
    });
    expect(await problemReportDetail(await as(admin), withOwn.id)).toMatchObject({
      errorReference: own?.reference,
      errorGroupId: own?.groupId,
    });
    expect((await errorGroupDetail(await as(admin), theirs?.groupId ?? '')).reports.map((entry) => entry.id)).not.toContain(withTheirs.id);
  });
});

describe('System status (ER-6 to ER-9)', () => {
  it('a new group tells the Super Admin; completed and failing again reopens and tells once more; only the Super Admin reads', async () => {
    const tag = newId().slice(-8);
    const route = `/api/v1/status-${tag}`;
    const error = failure(`Status ${tag}`);
    const kept = await captureError({ source: 'API', route, error, userId: anna, unitId: unit });
    const groupId = kept?.groupId ?? '';
    const told = async () =>
      (
        await ownerQuery<{ n: string }>(
          pool,
          `SELECT count(*) AS n FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'recordId' = $1`,
          [groupId],
        )
      )[0]?.n;
    expect(await told()).toBe('1');
    await captureError({ source: 'API', route, error });
    expect(await told()).toBe('1');

    expect(await answer(listErrorGroups(await as(director), {}))).toBe('PERMISSION_DENIED');
    expect(await answer(systemStatus(await as(anna)))).toBe('PERMISSION_DENIED');
    const list = await listErrorGroups(await as(admin), { limit: 50 });
    expect(list.items.find((row) => row.id === groupId)).toMatchObject({ occurrences: 2, state: 'OPEN', module: `status-${tag}` });
    const detail = await errorGroupDetail(await as(admin), groupId);
    expect(detail).toMatchObject({ affected: 1, lastReference: expect.stringMatching(/^E-/) });
    expect(detail.events).toHaveLength(2);
    expect(detail.events.some((event) => event.unit === 'ERA')).toBe(true);

    expect(await answer(setErrorGroupState(await as(admin), groupId, { version: detail.version + 1, state: 'COMPLETED' }))).toBe(
      'VERSION_CONFLICT',
    );
    const done = await setErrorGroupState(await as(admin), groupId, { version: detail.version, state: 'COMPLETED' });
    expect(done).toMatchObject({ state: 'COMPLETED', completedBy: expect.any(String) });
    expect((await listErrorGroups(await as(admin), { state: 'COMPLETED', limit: 50 })).items.map((row) => row.id)).toContain(groupId);
    // The same error again: open again, told again.
    await captureError({ source: 'API', route, error });
    expect((await errorGroupDetail(await as(admin), groupId)).state).toBe('OPEN');
    expect(await told()).toBe('2');

    const status = await systemStatus(await as(admin));
    expect(status.openErrorGroups24h).toBeGreaterThanOrEqual(1);
    expect(status.environment).toMatchObject({ name: 'development', release: expect.any(String) });
    expect(status.jobs.find((job) => job.queue === 'system.heartbeat')).toMatchObject({ scheduled: true });
  });

  it('old occurrences and job runs are removed; the group stays; job runs without a hotel are the Super Admin’s to read', async () => {
    const tag = newId().slice(-8);
    const kept = await captureError({ source: 'JOB', route: `prune.${tag}`, error: failure(`alt ${tag}`) });
    await ownerQuery(pool, `UPDATE error_events SET occurred_at = now() - interval '100 days' WHERE reference = $1`, [kept?.reference]);
    expect((await pruneErrors()).removed).toBeGreaterThanOrEqual(1);
    const [left] = await ownerQuery<{ n: string }>(pool, `SELECT count(*) AS n FROM error_events WHERE group_id = $1`, [kept?.groupId]);
    expect(left?.n).toBe('0');
    expect((await errorGroupDetail(await as(admin), kept?.groupId ?? '')).occurrences).toBe(1);

    const old = new Date(Date.now() - 40 * 86_400_000);
    await recordJobRun({ jobType: `prune.${tag}`, startedAt: old, finishedAt: old, status: 'SUCCEEDED' });
    await recordJobRun({ jobType: `prune.${tag}`, startedAt: new Date(), finishedAt: new Date(), status: 'FAILED', errorEventId: null });
    const seenBy = async (userId: string) => {
      const ctx = await as(userId);
      const { withScope, scopeOf } = await import('../src');
      return withScope(scopeOf(ctx), (tx) => tx.jobRunLog.count({ where: { jobType: `prune.${tag}` } }));
    };
    expect(await seenBy(admin)).toBe(2);
    expect(await seenBy(director)).toBe(0);
    expect((await pruneJobRuns()).removed).toBeGreaterThanOrEqual(1);
    expect(await seenBy(admin)).toBe(1);
  });
});

describe('problem reports on System status (PB-1 to PB-4)', () => {
  it('listed by state, linked to their error, replied to the reporter, forwarded with a note; not for a hotel director', async () => {
    const tag = newId().slice(-8);
    const kept = await captureError({ source: 'PAGE', route: '/tasks', error: failure(`Meldung ${tag}`), userId: anna });
    const id = newId();
    const sent = await reportProblem(await as(anna), id, {
      area: 'Aufgaben',
      page: '/tasks',
      occurredAt: new Date().toISOString(),
      description: `Die Seite ist abgestürzt ${tag}`,
      errorReference: kept?.reference,
    });
    expect(await answer(listProblemReports(await as(director), {}))).toBe('PERMISSION_DENIED');
    expect(await answer(problemReportDetail(await as(anna), id))).toBe('PERMISSION_DENIED');
    const list = await listProblemReports(await as(admin), { state: 'OPEN', limit: 50 });
    expect(list.items.find((row) => row.id === id)).toMatchObject({ reference: sent.reference, state: 'OPEN', replies: 0 });
    let detail = await problemReportDetail(await as(admin), id);
    expect(detail).toMatchObject({ errorReference: kept?.reference, errorGroupId: kept?.groupId });
    expect((await errorGroupDetail(await as(admin), kept?.groupId ?? '')).reports.map((report) => report.id)).toContain(id);

    expect(await answer(replyToProblemReport(await as(admin), id, newId(), '   '))).toBe('VALIDATION_ERROR');
    const replyId = newId();
    detail = await replyToProblemReport(await as(admin), id, replyId, 'Danke, wir haben den Fehler gefunden.');
    // The same reply sent twice is one reply.
    detail = await replyToProblemReport(await as(admin), id, replyId, 'Danke, wir haben den Fehler gefunden.');
    expect(detail).toMatchObject({ state: 'IN_PROGRESS', replies: 1 });
    expect(detail.replyList[0]).toMatchObject({ text: 'Danke, wir haben den Fehler gefunden.' });
    const jobs = await ownerQuery<{ data: unknown }>(
      pool,
      `SELECT data FROM pgboss.job WHERE name = 'notifications.fanout' AND data->>'recordId' = $1 AND data->>'event' = 'problems.report.replied'`,
      [id],
    );
    expect(jobs).toHaveLength(1);
    const { runFanout } = await import('../src/platform/notifications/fanout.service');
    for (const job of jobs) await runFanout(job.data as Parameters<typeof runFanout>[0]);
    const told = await ownerQuery<{ recipient_user_id: string }>(
      pool,
      `SELECT recipient_user_id FROM notifications WHERE entity_id = $1 AND event_type_key = 'problems.report.replied'`,
      [id],
    );
    expect(told.map((row) => row.recipient_user_id)).toEqual([anna]);

    expect(await answer(changeProblemReport(await as(admin), id, { version: 1, state: 'COMPLETED' }))).toBe('VERSION_CONFLICT');
    detail = await changeProblemReport(await as(admin), id, { version: detail.version, forwardedNote: 'Per E-Mail an Webforest, 30.11.' });
    expect(detail).toMatchObject({ forwarded: true, forwardedNote: 'Per E-Mail an Webforest, 30.11.' });
    detail = await changeProblemReport(await as(admin), id, { version: detail.version, state: 'COMPLETED' });
    expect(detail.state).toBe('COMPLETED');
    expect(await answer(changeProblemReport(await as(director), id, { version: detail.version, state: 'OPEN' }))).toBe('PERMISSION_DENIED');
    void system;
  });
});
