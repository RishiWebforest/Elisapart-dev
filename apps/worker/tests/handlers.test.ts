import { disconnectDb, systemScope, withScope } from '@elisapart/core';
import { QUEUES, SCHEDULES } from '@elisapart/core/jobs';
import type { Job } from 'pg-boss';
import { afterAll, describe, expect, it } from 'vitest';
import { handlers } from '../src/handlers';
import { withRunLog } from '../src/run';

afterAll(disconnectDb);

const fakeJob = (id: string) => ({ id, name: 'test', data: {} }) as unknown as Job<object>;

describe('worker handlers', () => {
  it('every queue in core has exactly one handler', () => {
    expect(Object.keys(handlers).sort()).toEqual(Object.values(QUEUES).sort());
  });

  it('the recurring jobs are scheduled: heartbeat, log partitions, sign-in cleanup, the notification tick', () => {
    expect(SCHEDULES.map((schedule) => schedule.queue).sort()).toEqual(
      [
        QUEUES.auditPartitionMaintenance,
        QUEUES.authCleanup,
        QUEUES.backupsMonitor,
        QUEUES.errorsPrune,
        QUEUES.exportsExpire,
        QUEUES.filesCleanup,
        QUEUES.hrTick,
        QUEUES.importsExpire,
        QUEUES.interfacesCheck,
        QUEUES.jobRunsPrune,
        QUEUES.modulesActivateGoLive,
        QUEUES.notificationsArchive,
        QUEUES.notificationsTick,
        QUEUES.retentionScan,
        QUEUES.supportExpire,
        QUEUES.systemHeartbeat,
        QUEUES.tasksRecurring,
        QUEUES.timeTick,
        QUEUES.viewAsTimeout,
      ].sort(),
    );
  });

  it('a successful run is logged as SUCCEEDED with its summary', async () => {
    const id = '0195f0c0-0000-7000-8000-000000000001';
    await withRunLog('test.ok', async () => ({ sent: 2 }))([fakeJob(id)]);
    const rows = await withScope(systemScope('test'), (tx) => tx.jobRunLog.findMany({ where: { jobId: id } }));
    expect(rows.map((r) => [r.status, r.summary])).toEqual([['SUCCEEDED', { sent: 2 }]]);
  });

  it('a failed run is logged as FAILED and the error reaches pg-boss for a retry', async () => {
    const id = '0195f0c0-0000-7000-8000-000000000002';
    await expect(
      withRunLog('test.fail', async () => {
        throw new Error('provider down');
      })([fakeJob(id)]),
    ).rejects.toThrow('provider down');
    const rows = await withScope(systemScope('test'), (tx) => tx.jobRunLog.findMany({ where: { jobId: id } }));
    // Slice 2h: the failure is kept as an error; its run names the reference.
    expect(rows.map((r) => [r.status, r.summary])).toEqual([
      ['FAILED', { error: 'provider down', reference: expect.stringMatching(/^E-/) }],
    ]);
    expect(rows[0]?.errorEventId).toEqual(expect.any(String));
  });
});
