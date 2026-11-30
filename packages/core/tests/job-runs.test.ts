import { afterAll, describe, expect, it } from 'vitest';
import { checkReadiness, disconnectDb, newId, recordJobRun, systemScope, withScope } from '../src';
import { stopSenderBoss } from '../src/platform/jobs';

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('job run log', () => {
  it('records a run', async () => {
    const jobType = `test.${newId()}`;
    const now = new Date();
    await recordJobRun({ jobType, startedAt: now, finishedAt: now, status: 'SUCCEEDED', summary: { count: 3 } });
    const rows = await withScope(systemScope('test'), (tx) => tx.jobRunLog.findMany({ where: { jobType } }));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.summary).toEqual({ count: 3 });
  });

  it('is never changed; only the system removes old rows (slice 2h: the nightly clean-up)', async () => {
    await expect(withScope(systemScope('test'), (tx) => tx.jobRunLog.updateMany({ data: { status: 'FAILED' } }))).rejects.toThrow(
      /permission denied/,
    );
    // A person's scope removes nothing, whatever it asks for: the delete rule lets only the system through.
    const asPerson = await withScope({ kind: 'units', unitIds: [], groupLevel: true }, (tx) => tx.jobRunLog.deleteMany({}));
    expect(asPerson.count).toBe(0);
    const old = new Date(Date.now() - 400 * 86_400_000);
    await recordJobRun({ jobType: 'test.old', startedAt: old, finishedAt: old, status: 'SUCCEEDED' });
    const asSystem = await withScope(systemScope('test'), (tx) => tx.jobRunLog.deleteMany({ where: { jobType: 'test.old' } }));
    expect(asSystem.count).toBeGreaterThanOrEqual(1);
  });

  it('a run can’t finish before it started', async () => {
    const now = new Date();
    await expect(
      recordJobRun({ jobType: 'test.bad', startedAt: now, finishedAt: new Date(now.getTime() - 1000), status: 'SUCCEEDED' }),
    ).rejects.toThrow();
  });
});

describe('readiness', () => {
  it('reports the database and the job schema', async () => {
    expect(await checkReadiness()).toEqual({ database: true, jobs: true });
  });
});
