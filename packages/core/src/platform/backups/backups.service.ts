// Backups and restore tests (slice 2h part 3; SA-16; PLAT-57; rules BK-1 to BK-6, decisions D-9, D-10).
// The portal does not make backups: the hosting side makes them and reports each run with a command on
// the server (`pnpm cli ops backup-run`). The portal keeps what was reported, shows the last successful
// database and document backup, and warns: a failed run at once, and every hour a backup that is overdue,
// a restore test that is coming up or due, and a processor whose review day has come. A restore test is
// recorded by hand; the next one is due `system.restoreTest.intervalDays` later. Rows are never changed.
import { isUniqueViolation } from '../../db/conflicts';
import { systemScope, withScope, type Tx } from '../../db/scope';
import { writeAudit } from '../audit/audit.service';
import { berlinDate, berlinTime, isCalendarDay, nextDay } from '../dates';
import { AppError } from '../errors';
import { newId } from '../ids';
import { isUuid, pageRequest, pageWithin } from '../lists';
import { notify, notifyOnce } from '../notifications/notify';
import { authorize } from '../rights/engine/authorize';
import { actorOf, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { ADMIN_SETTINGS, SYSTEM_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';

const STATUS_RIGHT = 'admin.system_status_view';
const HOUR = 3_600_000;
/** A run may be reported a little "ahead" when the clocks of two servers differ. */
const CLOCK_SLACK_MS = 5 * 60_000;

export const BACKUP_KINDS = ['DATABASE', 'FILES'] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);
const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);
const addDays = (day: string, days: number) => dayOf(new Date(dateOf(day).getTime() + days * 86_400_000));
/** A moment as the hotels' clocks show it: "30.11.2026 06:00". */
const shown = (at: Date) => `${berlinDate(at).split('-').reverse().join('.')} ${berlinTime(at)}`;
const shownDay = (day: string) => day.split('-').reverse().join('.');

export interface BackupRunView {
  id: string;
  kind: BackupKind;
  startedAt: string;
  finishedAt: string;
  state: 'SUCCEEDED' | 'FAILED';
  location: string | null;
  sizeBytes: number | null;
  error: string | null;
  reportedAt: string;
}

export interface BackupRunInput {
  kind: string;
  startedAt: string;
  finishedAt: string;
  state: string;
  location?: string | null;
  sizeBytes?: number | null;
  error?: string | null;
}

type RunRow = Awaited<ReturnType<Tx['backupRun']['findUniqueOrThrow']>>;
const runView = (row: RunRow): BackupRunView => ({
  id: row.id,
  kind: row.kind,
  startedAt: row.startedAt.toISOString(),
  finishedAt: row.finishedAt.toISOString(),
  state: row.state,
  location: row.location,
  sizeBytes: row.sizeBytes === null ? null : Number(row.sizeBytes),
  error: row.error,
  reportedAt: row.reportedAt.toISOString(),
});

/** BK-2, BK-3: how one kind of backup stands. */
export interface BackupKindStatus {
  kind: BackupKind;
  /** `NONE`: nothing reported yet. `FAILED`: the latest run failed. `OVERDUE`: no successful run within the set hours. */
  state: 'NONE' | 'OK' | 'FAILED' | 'OVERDUE';
  lastSuccessAt: string | null;
  /** The latest run reported, whatever its result. */
  lastRun: BackupRunView | null;
  maxAgeHours: number;
}

export interface RestoreTestView {
  id: string;
  performedOn: string;
  performedBy: string;
  result: 'PASSED' | 'FAILED';
  /** Which backup was restored, in words. */
  backup: string;
  notes: string | null;
  nextDueOn: string;
}

export interface RestoreTestStatus {
  /**
   * `NONE`: no due day yet (no test recorded and no backup reported). `DUE_SOON`: within the reminder days.
   * `FAILED` (BK-7): the last test failed; a new one is due now, until one that passed is recorded.
   */
  state: 'NONE' | 'OK' | 'DUE_SOON' | 'DUE' | 'FAILED';
  last: RestoreTestView | null;
  dueOn: string | null;
  intervalDays: number;
  recent: RestoreTestView[];
  /** The successful backups a test can name, newest first. */
  backups: { id: string; label: string }[];
}

export interface BackupStatus {
  database: BackupKindStatus;
  files: BackupKindStatus;
  restoreTest: RestoreTestStatus;
}

const kindWord = (kind: BackupKind) => (kind === 'DATABASE' ? 'Datenbank' : 'Dokumente');
const backupLabel = (run: { kind: BackupKind; finishedAt: Date }) => `${kindWord(run.kind)} · ${shown(run.finishedAt)}`;

async function kindStatus(tx: Tx, kind: BackupKind, now: Date): Promise<{ status: BackupKindStatus; lastSuccessId: string | null }> {
  const maxAgeHours = await getSetting(
    tx,
    kind === 'DATABASE' ? SYSTEM_SETTINGS.backupDatabaseMaxAgeHours : SYSTEM_SETTINGS.backupFilesMaxAgeHours,
  );
  const lastRun = await tx.backupRun.findFirst({ where: { kind }, orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }] });
  const lastSuccess = await tx.backupRun.findFirst({
    where: { kind, state: 'SUCCEEDED' },
    orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
  });
  const overdue = !lastSuccess || now.getTime() - lastSuccess.finishedAt.getTime() > maxAgeHours * HOUR;
  return {
    status: {
      kind,
      // BK-3: nothing is overdue before the first run is reported.
      state: !lastRun ? 'NONE' : lastRun.state === 'FAILED' ? 'FAILED' : overdue ? 'OVERDUE' : 'OK',
      lastSuccessAt: lastSuccess?.finishedAt.toISOString() ?? null,
      lastRun: lastRun ? runView(lastRun) : null,
      maxAgeHours,
    },
    lastSuccessId: lastSuccess?.id ?? null,
  };
}

const testInclude = { performedBy: { select: { displayName: true } }, backupRun: { select: { kind: true, finishedAt: true } } } as const;
type TestRow = Awaited<ReturnType<Tx['restoreTest']['findUniqueOrThrow']>> & {
  performedBy: { displayName: string };
  backupRun: { kind: BackupKind; finishedAt: Date } | null;
};
const testView = (row: TestRow): RestoreTestView => ({
  id: row.id,
  performedOn: dayOf(row.performedOn),
  performedBy: row.performedBy.displayName,
  result: row.result,
  backup: row.backupRun ? backupLabel(row.backupRun) : (row.backupDescription ?? ''),
  notes: row.notes,
  nextDueOn: dayOf(row.nextDueOn),
});

async function restoreStatus(tx: Tx, now: Date): Promise<RestoreTestStatus> {
  const intervalDays = await getSetting(tx, ADMIN_SETTINGS.restoreTestIntervalDays);
  const remindDays = await getSetting(tx, SYSTEM_SETTINGS.restoreTestRemindDaysBefore);
  const recent = await tx.restoreTest.findMany({
    orderBy: [{ performedOn: 'desc' }, { createdAt: 'desc' }],
    take: 5,
    include: testInclude,
  });
  const last = recent[0] ?? null;
  // D-10: the due day is worked out. Before the first test: the interval after the first successful backup.
  const first = last ? null : await tx.backupRun.findFirst({ where: { state: 'SUCCEEDED' }, orderBy: { finishedAt: 'asc' } });
  // BK-7 (review 04, F-08): a test that failed says the backups may not be usable. Nothing is stored for
  // that: the state is worked out from the last test, and a new test is due from the day of the failed one.
  const failed = last?.result === 'FAILED';
  const dueOn = last
    ? failed
      ? dayOf(last.performedOn)
      : dayOf(last.nextDueOn)
    : first
      ? addDays(berlinDate(first.finishedAt), intervalDays)
      : null;
  const today = berlinDate(now);
  const backups = await tx.backupRun.findMany({
    where: { state: 'SUCCEEDED' },
    orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
    take: 10,
  });
  return {
    state: failed ? 'FAILED' : !dueOn ? 'NONE' : today >= dueOn ? 'DUE' : today >= addDays(dueOn, -remindDays) ? 'DUE_SOON' : 'OK',
    last: last ? testView(last) : null,
    dueOn,
    intervalDays,
    recent: recent.map(testView),
    backups: backups.map((run) => ({ id: run.id, label: backupLabel(run) })),
  };
}

/** What System status shows about backups and restore tests; the caller has checked the right. */
export async function backupStatusIn(tx: Tx, now: Date): Promise<BackupStatus> {
  const database = (await kindStatus(tx, 'DATABASE', now)).status;
  const files = (await kindStatus(tx, 'FILES', now)).status;
  return { database, files, restoreTest: await restoreStatus(tx, now) };
}

/** `GET /system/backups`: the runs reported, newest first. */
export async function listBackupRuns(ctx: AuthContext, query: { kind?: string; page?: number; limit?: number }) {
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, STATUS_RIGHT, { unitId: null, access: 'read' });
    const kind = BACKUP_KINDS.find((value) => value === query.kind);
    const { page, limit } = pageRequest(query, 10, 50);
    const total = await tx.backupRun.count({ where: { kind } });
    const current = pageWithin(page, limit, total);
    const rows = await tx.backupRun.findMany({
      where: { kind },
      orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
      skip: (current - 1) * limit,
      take: limit,
    });
    return { items: rows.map(runView), pagination: { page: current, limit, total } };
  });
}

const moment = (value: string, field: string): Date => {
  const date = new Date(value);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || Number.isNaN(date.getTime()))
    throw invalid(field, 'invalid', 'A moment as 2026-11-30T06:00:00Z');
  return date;
};

/**
 * BK-1: a backup run as the hosting side reports it (the server command; no route). A failed run tells
 * system administration at once. The same id twice is one run; a run is never changed afterwards.
 */
export async function recordBackupRun(input: BackupRunInput, id: string = newId(), now = new Date()): Promise<BackupRunView> {
  if (!isUuid(id)) throw invalid('id', 'invalid', 'An id');
  const kind = BACKUP_KINDS.find((value) => value === input.kind);
  if (!kind) throw invalid('kind', 'invalid', 'database or files');
  if (input.state !== 'SUCCEEDED' && input.state !== 'FAILED') throw invalid('state', 'invalid', 'succeeded or failed');
  const state = input.state;
  const startedAt = moment(input.startedAt, 'startedAt');
  const finishedAt = moment(input.finishedAt, 'finishedAt');
  if (finishedAt < startedAt) throw invalid('finishedAt', 'before_start', 'The end is before the start');
  if (finishedAt.getTime() > now.getTime() + CLOCK_SLACK_MS) throw invalid('finishedAt', 'in_future', 'The end is in the future');
  const location = input.location?.trim() || null;
  const error = input.error?.trim() || null;
  if (location && location.length > 300) throw invalid('location', 'too_long', 'At most 300 characters');
  if (error && error.length > 500) throw invalid('error', 'too_long', 'At most 500 characters');
  if (state === 'SUCCEEDED' && error) throw invalid('error', 'not_allowed', 'A successful run has no error');
  const sizeBytes = input.sizeBytes ?? null;
  if (sizeBytes !== null && (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0)) throw invalid('sizeBytes', 'invalid', 'A size in bytes');
  return withScope(systemScope('backups: record a run'), async (tx) => {
    const existing = await tx.backupRun.findUnique({ where: { id } });
    if (existing) return runView(existing);
    const lastSuccess = await tx.backupRun.findFirst({ where: { kind, state: 'SUCCEEDED' }, orderBy: { finishedAt: 'desc' } });
    const row = await tx.backupRun.create({
      data: {
        id,
        kind,
        startedAt,
        finishedAt,
        state,
        location,
        sizeBytes: sizeBytes === null ? null : BigInt(sizeBytes),
        error,
        reportedAt: now,
      },
    });
    if (state === 'FAILED') {
      await notify(tx, {
        event: 'backups.failed',
        recordType: 'BackupRun',
        recordId: id,
        unitId: null,
        recipients: { groupHolders: { right: STATUS_RIGHT } },
        actorUserId: null,
        params: { kind, time: shown(finishedAt), last: lastSuccess ? shown(lastSuccess.finishedAt) : 'none' },
        dedupeKey: `backups.failed:${id}`,
      });
    }
    return runView(row);
  }).catch(async (error: unknown) => {
    // The same run reported twice at the same moment: the second finds the first.
    if (!isUniqueViolation(error)) throw error;
    return withScope(systemScope('backups: record a run'), async (tx) => runView(await tx.backupRun.findUniqueOrThrow({ where: { id } })));
  });
}

export interface RestoreTestInput {
  performedOn: string;
  /** A reported backup, or … */
  backupRunId?: string | null;
  /** … which backup it was, in words. */
  backupDescription?: string | null;
  result: string;
  notes?: string | null;
}

/** BK-4: a restore test, recorded by hand under the id the page made. The same id again returns it. */
export async function recordRestoreTest(ctx: AuthContext, id: string, input: RestoreTestInput): Promise<RestoreTestView> {
  if (!isUuid(id)) throw notFound();
  if (!isCalendarDay(input.performedOn)) throw invalid('performedOn', 'invalid', 'A day');
  if (input.performedOn > berlinDate(ctx.now)) throw invalid('performedOn', 'in_future', 'The day is in the future');
  if (input.result !== 'PASSED' && input.result !== 'FAILED') throw invalid('result', 'invalid', 'passed or failed');
  const result = input.result;
  const description = input.backupDescription?.trim() || null;
  const notes = input.notes?.trim() || null;
  if (description && description.length > 200) throw invalid('backupDescription', 'too_long', 'At most 200 characters');
  if (notes && notes.length > 2000) throw invalid('notes', 'too_long', 'At most 2000 characters');
  const backupRunId = input.backupRunId || null;
  if (backupRunId && !isUuid(backupRunId)) throw invalid('backupRunId', 'invalid', 'A reported backup');
  if (!backupRunId && !description) throw invalid('backupDescription', 'required', 'Which backup was restored');
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, STATUS_RIGHT, { unitId: null, access: 'write' });
    const existing = await tx.restoreTest.findUnique({ where: { id }, include: testInclude });
    if (existing) return testView(existing);
    if (backupRunId && !(await tx.backupRun.findUnique({ where: { id: backupRunId }, select: { id: true } })))
      throw invalid('backupRunId', 'invalid', 'A reported backup');
    const intervalDays = await getSetting(tx, ADMIN_SETTINGS.restoreTestIntervalDays);
    const nextDueOn = addDays(input.performedOn, intervalDays);
    await tx.restoreTest.create({
      data: {
        id,
        backupRunId,
        // A reported backup says which one it was; words are kept only without one.
        backupDescription: backupRunId ? null : description,
        performedOn: dateOf(input.performedOn),
        performedById: ctx.principal.userId,
        result,
        notes,
        nextDueOn: dateOf(nextDueOn),
      },
    });
    await writeAudit(tx, actorOf(ctx), {
      unitId: null,
      module: 'admin',
      entityType: 'RestoreTest',
      entityId: id,
      action: 'CREATE',
      changes: [
        { field: 'performedOn', old: null, new: input.performedOn },
        { field: 'result', old: null, new: result },
        { field: 'nextDueOn', old: null, new: nextDueOn },
      ],
    });
    // BK-7: a failed test is told at once to who sees System status (not to who recorded it: NT-2), unless a
    // later test is on record already (a failed test of last month entered after this month's passed one).
    const newer = await tx.restoreTest.count({ where: { performedOn: { gt: dateOf(input.performedOn) } } });
    if (result === 'FAILED' && newer === 0) {
      await notify(tx, {
        event: 'backups.restore-test',
        recordType: 'RestoreTest',
        recordId: id,
        unitId: null,
        recipients: { groupHolders: { right: STATUS_RIGHT } },
        actorUserId: ctx.principal.userId,
        params: { due: 'failed', date: shownDay(input.performedOn), last: shownDay(input.performedOn) },
        dedupeKey: `backups.restore-test:failed:${id}`,
      });
    }
    return testView(await tx.restoreTest.findUniqueOrThrow({ where: { id }, include: testInclude }));
  }).catch(async (error: unknown) => {
    // Sent twice at the same moment (a double tap): the second answer is the test the first one recorded.
    if (!isUniqueViolation(error)) throw error;
    return withScope(scopeOf(ctx), async (tx) => testView(await tx.restoreTest.findUniqueOrThrow({ where: { id }, include: testInclude })));
  });
}

/**
 * The job `backups.monitor` (every hour). BK-3: a backup that is overdue, once per last successful run and
 * not before the first run is reported. BK-5: a restore test, once when its reminder days begin and once
 * on its due day. PR-5: a processor on its next-review day.
 */
export async function monitorBackups(now = new Date()): Promise<{ overdue: number; restoreTest: number; reviews: number }> {
  return withScope(systemScope('backups: monitor'), async (tx) => {
    const today = berlinDate(now);
    let overdue = 0;
    for (const kind of BACKUP_KINDS) {
      const { status, lastSuccessId } = await kindStatus(tx, kind, now);
      if (status.state !== 'OVERDUE' || !status.lastRun) continue;
      const told = await notifyOnce(tx, {
        event: 'backups.overdue',
        recordType: 'BackupRun',
        recordId: status.lastRun.id,
        unitId: null,
        recipients: { groupHolders: { right: STATUS_RIGHT } },
        actorUserId: null,
        params: { kind, last: status.lastSuccessAt ? shown(new Date(status.lastSuccessAt)) : 'none', hours: status.maxAgeHours },
        dedupeKey: `backups.overdue:${kind}:${lastSuccessId ?? 'none'}`,
      });
      if (told) overdue += 1;
    }

    let restoreTest = 0;
    const restore = await restoreStatus(tx, now);
    if (restore.dueOn && (restore.state === 'DUE_SOON' || restore.state === 'DUE')) {
      // The record the message belongs to: the last test, or the backup the first due day was worked out from.
      const first = restore.last
        ? null
        : await tx.backupRun.findFirst({ where: { state: 'SUCCEEDED' }, orderBy: { finishedAt: 'asc' }, select: { id: true } });
      const record = restore.last
        ? { recordType: 'RestoreTest' as const, recordId: restore.last.id }
        : first
          ? { recordType: 'BackupRun' as const, recordId: first.id }
          : null;
      if (record) {
        const told = await notifyOnce(tx, {
          event: 'backups.restore-test',
          ...record,
          unitId: null,
          recipients: { groupHolders: { right: STATUS_RIGHT } },
          actorUserId: null,
          params: {
            due: restore.state === 'DUE' ? 'yes' : 'no',
            date: shownDay(restore.dueOn),
            last: restore.last ? shownDay(restore.last.performedOn) : 'none',
          },
          dedupeKey: `backups.restore-test:${restore.dueOn}:${restore.state === 'DUE' ? 'due' : 'soon'}`,
        });
        if (told) restoreTest += 1;
      }
    }

    let reviews = 0;
    const due = await tx.processor.findMany({
      where: { state: { not: 'RETIRED' }, reviewDueOn: { lt: dateOf(nextDay(today)) } },
      select: { id: true, name: true, reviewDueOn: true },
    });
    for (const processor of due) {
      if (!processor.reviewDueOn) continue;
      const day = dayOf(processor.reviewDueOn);
      const told = await notifyOnce(tx, {
        event: 'processors.review',
        recordType: 'Processor',
        recordId: processor.id,
        unitId: null,
        recipients: { groupHolders: { right: 'admin.processors_manage' } },
        actorUserId: null,
        params: { name: processor.name, date: shownDay(day) },
        dedupeKey: `processors.review:${processor.id}:${day}`,
      });
      if (told) reviews += 1;
    }
    return { overdue, restoreTest, reviews };
  });
}
