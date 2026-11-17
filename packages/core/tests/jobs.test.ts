// Why pg-boss (decision of 17 Nov 2026): a job is created in the same transaction as its data.
import { afterAll, describe, expect, it } from 'vitest';
import { disconnectDb, systemScope, withScope } from '../src';
import { db } from '../src/db/client';
import { enqueue, QUEUES, stopSenderBoss } from '../src/platform/jobs';
import { ownerPool } from '../src/testing';

const owner = ownerPool();

afterAll(async () => {
  await stopSenderBoss();
  await owner.end();
  await disconnectDb();
});

async function jobsWithMarker(marker: string): Promise<number> {
  const result = await owner.query(`SELECT count(*)::int AS n FROM pgboss.job WHERE name = $1 AND data->>'marker' = $2`, [
    QUEUES.systemHeartbeat,
    marker,
  ]);
  return result.rows[0].n;
}

describe('enqueue inside a transaction', () => {
  it('a committed transaction leaves its job behind', async () => {
    const id = await withScope(systemScope('test'), (tx) => enqueue(tx, QUEUES.systemHeartbeat, { marker: 'commit' }));
    expect(id).toBeTruthy();
    expect(await jobsWithMarker('commit')).toBe(1);
  });

  it('a rolled-back transaction leaves no job', async () => {
    await expect(
      withScope(systemScope('test'), async (tx) => {
        await enqueue(tx, QUEUES.systemHeartbeat, { marker: 'rollback' });
        throw new Error('business rule failed after the job was queued');
      }),
    ).rejects.toThrow('business rule failed');
    expect(await jobsWithMarker('rollback')).toBe(0);
  });

  it('the app role cannot change the job schema (schema upgrades stay with the deploy step)', async () => {
    await expect(db().$executeRawUnsafe('CREATE TABLE pgboss.not_allowed (id int)')).rejects.toThrow(/permission denied/);
  });
});
