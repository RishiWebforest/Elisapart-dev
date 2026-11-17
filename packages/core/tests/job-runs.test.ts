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

  it('is append-only for the app role', async () => {
    await expect(withScope(systemScope('test'), (tx) => tx.jobRunLog.updateMany({ data: { status: 'FAILED' } }))).rejects.toThrow(
      /permission denied/,
    );
    await expect(withScope(systemScope('test'), (tx) => tx.jobRunLog.deleteMany({}))).rejects.toThrow(/permission denied/);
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
