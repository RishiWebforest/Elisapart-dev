// Review of the worker wrapper (run.ts): finding P6 and the failure path.
import { disconnectDb, newId, recordJobRun, systemScope, withScope } from '@elisapart/core';
import type * as Core from '@elisapart/core';
import type { Job } from 'pg-boss';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withRunLog } from '../src/run';

// recordJobRun stays the real function; a test can make one call fail, as a short database outage would.
vi.mock('@elisapart/core', async (importOriginal) => {
  const actual = await importOriginal<typeof Core>();
  return { ...actual, recordJobRun: vi.fn(actual.recordJobRun) };
});

afterAll(disconnectDb);
beforeEach(() => {
  vi.mocked(recordJobRun).mockClear();
});

const fakeJob = (id: string) => ({ id, name: 'test', data: {} }) as unknown as Job<object>;
const runsOf = (jobId: string) =>
  withScope(systemScope('test'), (tx) => tx.jobRunLog.findMany({ where: { jobId }, select: { status: true, summary: true } }));

describe('withRunLog', () => {
  it('a failing handler is logged FAILED and its error is rethrown, so pg-boss retries', async () => {
    const id = newId();
    await expect(
      withRunLog('review.fail', async () => {
        throw new Error('provider down');
      })([fakeJob(id)]),
    ).rejects.toThrow('provider down');
    // Slice 2h: the run also names the reference of the kept error.
    expect(await runsOf(id)).toEqual([{ status: 'FAILED', summary: { error: 'provider down', reference: expect.stringMatching(/^E-/) } }]);
  });

  it('a handler that throws something other than an Error is logged with its text', async () => {
    const id = newId();
    await expect(
      withRunLog('review.fail', async () => {
        throw 'plain text';
      })([fakeJob(id)]),
    ).rejects.toBe('plain text');
    expect(await runsOf(id)).toEqual([{ status: 'FAILED', summary: { error: 'plain text', reference: expect.stringMatching(/^E-/) } }]);
  });

  it('every job of a batch runs and is logged', async () => {
    const ids = [newId(), newId()];
    const seen: string[] = [];
    await withRunLog('review.batch', async (job) => {
      seen.push(job.id);
      return { ok: true };
    })(ids.map(fakeJob));
    expect(seen).toEqual(ids);
    for (const id of ids) expect(await runsOf(id)).toEqual([{ status: 'SUCCEEDED', summary: { ok: true } }]);
  });

  it('P6: if writing SUCCEEDED fails after the handler succeeded, the job is not reported failed or run again', async () => {
    const id = newId();
    const handler = vi.fn(async () => ({ sent: 1 }));
    vi.mocked(recordJobRun).mockImplementationOnce(async () => {
      throw new Error('job run log unavailable');
    });
    const outcome = await withRunLog(
      'review.log-fails',
      handler,
    )([fakeJob(id)]).then(
      () => 'resolved',
      (error: unknown) => `rejected: ${String(error)}`,
    );
    expect(handler).toHaveBeenCalledTimes(1);
    expect({ outcome, runs: await runsOf(id) }).toEqual({ outcome: 'resolved', runs: [] });
  });
});
