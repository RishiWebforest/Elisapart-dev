// Slice 2f part 3: retention (RT-1 to RT-6). Periods with their minimum and the day they apply from,
// holds, the weekly scan of closed tasks and their files, "keep longer", only the Super Admin, nothing
// deleted.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  buildAuthContext,
  clearGrantCache,
  createTask,
  disconnectDb,
  keepLonger,
  liftHold,
  newId,
  retentionDue,
  retentionOverview,
  runRetentionScan,
  setHold,
  setRetentionPeriod,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { changeSetting } from '../src/platform/settings/settings.admin';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, dayFromToday } from './helpers';

let unitA: string;
let unitB: string;
let admin: string;
let director: string;
let anna: string;
const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const year = new Date().getUTCFullYear();

/** A task closed `yearsAgo` years ago, in a hotel. */
async function closedTask(unitId: string, yearsAgo: number, assignee: string, by: string) {
  const made = await createTask(await as(by), newId(), {
    unitId,
    title: `Alt ${newId().slice(-6)}`,
    assigneeUserId: assignee,
    dueOn: dayFromToday(1),
  });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.scope', 'system', true)`);
    await client.query(
      `UPDATE tasks SET status = 'COMPLETED', completed_at = now() - make_interval(years => $2), archived_at = now() - make_interval(years => $2) WHERE id = $1`,
      [made.id, yearsAgo],
    );
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  return made;
}

beforeAll(async () => {
  unitA = await createUnit('RNA');
  unitB = await createUnit('RNB');
  admin = await createUser();
  await assignRole(admin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitA);
  anna = await createUser();
  await assignRole(anna, 'EMP', unitA);
  const directorB = await createUser();
  await assignRole(directorB, 'LA', unitB);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await pool.end();
  await disconnectDb();
});

describe('periods (RT-1, RT-2)', () => {
  it('OQ-25 defaults; never below the minimum; longer from a later day; only the Super Admin', async () => {
    const overview = await retentionOverview(await as(admin));
    expect(overview.categories.find((row) => row.key === 'tasks')).toMatchObject({ years: 2, minimumYears: 2, action: 'DELETE' });
    expect(overview.categories.find((row) => row.key === 'personnel-file')).toMatchObject({ years: 3, action: 'ANONYMISE' });
    expect(overview.categories.find((row) => row.key === 'accounting')).toMatchObject({ years: 10 });
    expect(await answer(setRetentionPeriod(await as(admin), 'tasks', { years: 1, effectiveFrom: dayFromToday(0) }))).toBe(
      'RETENTION_BELOW_MINIMUM',
    );
    expect(await answer(setRetentionPeriod(await as(admin), 'tasks', { years: 3, effectiveFrom: dayFromToday(-1) }))).toBe(
      'VALIDATION_ERROR',
    );
    expect(await answer(setRetentionPeriod(await as(director), 'tasks', { years: 3, effectiveFrom: dayFromToday(1) }))).toBe(
      'PERMISSION_DENIED',
    );
    expect(await answer(retentionOverview(await as(anna)))).toBe('PERMISSION_DENIED');
    const later = await setRetentionPeriod(await as(admin), 'media', { years: 12, effectiveFrom: dayFromToday(30) });
    expect(later.categories.find((row) => row.key === 'media')).toMatchObject({ years: 10, next: { years: 12 } });
  });
});

describe('the scan, holds and keep longer (RT-3 to RT-6)', () => {
  it('lists closed tasks past their period, marks what a hold keeps, keeps longer with a reason; deletes nothing', async () => {
    const old = await closedTask(unitA, 3, anna, director);
    const recent = await closedTask(unitA, 1, anna, director);
    await runRetentionScan();
    let due = await retentionDue(await as(admin), { category: 'tasks', limit: 100 });
    const oldRow = due.items.find((row) => row.recordId === old.id);
    expect(oldRow).toMatchObject({ type: 'Task', state: 'DUE' });
    expect(due.items.find((row) => row.recordId === recent.id)).toBeUndefined();
    // Nothing deleted.
    expect((await ownerQuery<{ n: string }>(pool, `SELECT count(*) AS n FROM tasks WHERE id = $1`, [old.id]))[0]?.n).toBe('1');

    // A hold on tasks of Potsdam for that year: on hold at once; lifted: due again.
    const anchorYear = (oldRow?.anchorOn ?? '').slice(0, 4);
    const holdId = newId();
    expect(
      await answer(
        setHold(await as(admin), holdId, {
          unitId: unitA,
          categories: [],
          periodFrom: `${anchorYear}-01-01`,
          periodTo: `${anchorYear}-12-31`,
          reason: 'x',
          until: null,
        }),
      ),
    ).toBe('VALIDATION_ERROR');
    const held = await setHold(await as(admin), holdId, {
      unitId: unitA,
      categories: ['tasks'],
      periodFrom: `${anchorYear}-01-01`,
      periodTo: `${anchorYear}-12-31`,
      reason: 'Angekündigte Betriebsprüfung',
      until: null,
    });
    expect(held.holds.find((hold) => hold.id === holdId)).toMatchObject({ active: true, categories: ['tasks'] });
    due = await retentionDue(await as(admin), { category: 'tasks', limit: 100 });
    expect(due.items.find((row) => row.recordId === old.id)).toMatchObject({ state: 'ON_HOLD', hold: 'Angekündigte Betriebsprüfung' });
    const hold = held.holds.find((entry) => entry.id === holdId);
    expect(await answer(liftHold(await as(admin), holdId, { version: hold?.version ?? 1, reason: '  ' }))).toBe('VALIDATION_ERROR');
    await liftHold(await as(admin), holdId, { version: hold?.version ?? 1, reason: 'Prüfung abgeschlossen' });
    due = await retentionDue(await as(admin), { category: 'tasks', limit: 100 });
    const again = due.items.find((row) => row.recordId === old.id);
    expect(again).toMatchObject({ state: 'DUE' });

    // Keep longer, with a reason and a later day; the next scan leaves it kept.
    const kept = await keepLonger(await as(admin), again?.id ?? '', {
      version: again?.version ?? 1,
      reason: 'Laufender Rechtsstreit',
      until: `${year + 2}-12-31`,
    });
    expect(kept).toMatchObject({ state: 'KEPT', keptReason: 'Laufender Rechtsstreit' });
    expect(
      await answer(keepLonger(await as(admin), kept.id, { version: again?.version ?? 1, reason: 'x', until: `${year + 3}-01-01` })),
    ).toBe('VERSION_CONFLICT');
    await runRetentionScan();
    due = await retentionDue(await as(admin), { category: 'tasks', limit: 100 });
    expect(due.items.find((row) => row.recordId === old.id)).toMatchObject({ state: 'KEPT' });
  });

  it('a longer period takes a record off the list at the next scan; the scan twice is the same', async () => {
    const old = await closedTask(unitA, 3, anna, director);
    await runRetentionScan();
    await runRetentionScan();
    const twice = await ownerQuery<{ n: string }>(pool, `SELECT count(*) AS n FROM retention_candidates WHERE entity_id = $1`, [old.id]);
    expect(twice[0]?.n).toBe('1');
    await setRetentionPeriod(await as(admin), 'tasks', { years: 5, effectiveFrom: dayFromToday(0) });
    await runRetentionScan();
    expect(
      (await retentionDue(await as(admin), { category: 'tasks', limit: 100 })).items.find((row) => row.recordId === old.id),
    ).toBeUndefined();
    // Back to the default, so the test files after this one find the period they expect; the record is due again.
    await setRetentionPeriod(await as(admin), 'tasks', { years: 2, effectiveFrom: dayFromToday(0) });
    await runRetentionScan();
    expect(
      (await retentionDue(await as(admin), { category: 'tasks', limit: 100 })).items.find((row) => row.recordId === old.id),
    ).toMatchObject({ state: 'DUE' });
  });
});

// Review 04, F-24, each point first seen failing.
describe('review 04: small points of retention', () => {
  it('a period is changed on the retention screen only: the general settings change does not take it', async () => {
    const before = (await retentionOverview(await as(admin))).categories.find((row) => row.key === 'media');
    // The Super Admin holds the right for central settings too; the period still has its own way in, with its own right and rules.
    expect(await answer(changeSetting(await as(admin), 'retention.period.media', { value: 25 }))).toBe('NOT_FOUND');
    expect(await answer(changeSetting(await as(admin), 'retention.period.tasks', { value: 1 }))).toBe('NOT_FOUND');
    expect((await retentionOverview(await as(admin))).categories.find((row) => row.key === 'media')).toEqual(before);
    // Another setting still goes that way.
    expect(await answer(changeSetting(await as(admin), 'search.minQueryLength', { value: 2 }))).toBe('ok');
  });

  it('a record that was kept longer leaves the list once it is no longer due', async () => {
    const old = await closedTask(unitA, 3, anna, director);
    await runRetentionScan();
    const row = (await retentionDue(await as(admin), { category: 'tasks', limit: 100 })).items.find((entry) => entry.recordId === old.id);
    expect(row).toMatchObject({ state: 'DUE' });
    await keepLonger(await as(admin), row?.id ?? '', { version: row?.version ?? 1, reason: 'Rechtsstreit', until: `${year + 2}-12-31` });
    const listed = async () =>
      (await ownerQuery<{ state: string }>(pool, `SELECT state::text FROM retention_candidates WHERE entity_id = $1`, [old.id])).map(
        (entry) => entry.state,
      );
    await runRetentionScan();
    expect(await listed()).toEqual(['KEPT']);
    // The task is open again: nothing about it is due, so its "kept longer" row goes too.
    await ownerQuery(pool, `UPDATE tasks SET status = 'OPEN', completed_at = NULL, archived_at = NULL WHERE id = $1`, [old.id]);
    await runRetentionScan();
    expect(await listed()).toEqual([]);
  });
});
