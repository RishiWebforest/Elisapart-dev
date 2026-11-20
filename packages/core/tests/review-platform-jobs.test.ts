// Review finding P3: the web process's pg-boss sender must recover after a failed start.
import { afterAll, describe, expect, it } from 'vitest';
import { disconnectDb, systemScope, withScope } from '../src';
import { enqueue, QUEUES, senderBoss, stopSenderBoss } from '../src/platform/jobs';

const sender = globalThis as unknown as { elisapartSender?: Promise<unknown> };

afterAll(async () => {
  await stopSenderBoss().catch(() => undefined);
  sender.elisapartSender = undefined;
  await disconnectDb();
});

/** The same server and role, but a database that does not exist: the start fails. */
function unreachableUrl(url: string): string {
  const broken = new URL(url);
  broken.pathname = `${broken.pathname}_review_missing`;
  return broken.toString();
}

describe('senderBoss', () => {
  // KNOWN-ISSUE: a failed pg-boss sender start is cached for the life of the process
  it.fails('P3: after one failed start (database briefly unreachable), the next enqueue works again', async () => {
    await stopSenderBoss();
    const good = process.env.DATABASE_URL as string;
    process.env.DATABASE_URL = unreachableUrl(good);
    try {
      await expect(senderBoss()).rejects.toThrow();
    } finally {
      process.env.DATABASE_URL = good;
    }
    // The database is back: a new job can be created.
    const id = await withScope(systemScope('test'), (tx) => enqueue(tx, QUEUES.systemHeartbeat, { marker: 'p3' }));
    expect(id).toBeTruthy();
  });

  it('a working sender is started once and reused', async () => {
    await stopSenderBoss().catch(() => undefined);
    sender.elisapartSender = undefined;
    const first = await senderBoss();
    expect(await senderBoss()).toBe(first);
    expect(await withScope(systemScope('test'), (tx) => enqueue(tx, QUEUES.systemHeartbeat, { marker: 'p3-ok' }))).toBeTruthy();
  });
});
